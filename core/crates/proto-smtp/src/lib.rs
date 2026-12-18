use std::time::Duration;

use lettre::address::Envelope;
use lettre::transport::smtp::authentication::{Credentials, DEFAULT_MECHANISMS, Mechanism};
use lettre::transport::smtp::client::{
    AsyncSmtpConnection, Certificate, CertificateStore, Tls, TlsParameters,
};
use lettre::transport::smtp::extension::ClientId;
use lettre::{AsyncSmtpTransport, AsyncTransport, Tokio1Executor};
use mail_model::{
    Credential, Error, Result, Security, ServerEndpoint, ServerKind, UntrustedCertificate,
};

const TIMEOUT: Duration = Duration::from_secs(60);
const CAPTURE_TIMEOUT: Duration = Duration::from_secs(10);

fn transport(
    endpoint: &ServerEndpoint,
    username: &str,
    credential: &Credential,
) -> Result<AsyncSmtpTransport<Tokio1Executor>> {
    let parameters = tls_parameters(&endpoint.host)?;
    let tls = match endpoint.security {
        Security::Tls => Tls::Wrapper(parameters),
        Security::StartTls => Tls::Required(parameters),
    };
    let builder = AsyncSmtpTransport::<Tokio1Executor>::builder_dangerous(&endpoint.host)
        .tls(tls)
        .port(endpoint.port)
        .timeout(Some(TIMEOUT));
    Ok(match credential {
        Credential::Password(password) => {
            builder.credentials(Credentials::new(username.to_owned(), password.to_owned()))
        }
        Credential::AccessToken(token) | Credential::OAuthBearer(token) => builder
            .credentials(Credentials::new(username.to_owned(), token.to_owned()))
            .authentication(vec![Mechanism::Xoauth2]),
    }
    .build())
}

fn tls_parameters(host: &str) -> Result<TlsParameters> {
    let store = if mail_tls::uses_platform_verifier() {
        CertificateStore::Default
    } else {
        CertificateStore::WebpkiRoots
    };
    mail_tls::extra_roots()
        .into_iter()
        .try_fold(
            TlsParameters::builder(host.to_owned()).certificate_store(store),
            |parameters, root| {
                Certificate::from_der(root.to_vec())
                    .map(|certificate| parameters.add_root_certificate(certificate))
            },
        )
        .and_then(|parameters| parameters.build_rustls())
        .map_err(|error| Error::InvalidInput(error.to_string()))
}

async fn unverified_connection(
    endpoint: &ServerEndpoint,
) -> std::result::Result<AsyncSmtpConnection, lettre::transport::smtp::Error> {
    let parameters = TlsParameters::builder(endpoint.host.clone())
        .certificate_store(CertificateStore::None)
        .dangerous_accept_invalid_certs(true)
        .dangerous_accept_invalid_hostnames(true)
        .build_rustls()?;
    let hello_name = ClientId::default();
    let server = (endpoint.host.as_str(), endpoint.port);
    match endpoint.security {
        Security::Tls => {
            AsyncSmtpConnection::connect_tokio1(
                server,
                Some(TIMEOUT),
                &hello_name,
                Some(parameters),
                None,
            )
            .await
        }
        Security::StartTls => {
            let mut connection =
                AsyncSmtpConnection::connect_tokio1(server, Some(TIMEOUT), &hello_name, None, None)
                    .await?;
            connection.starttls(parameters, &hello_name).await?;
            Ok(connection)
        }
    }
}

async fn pinned_connection(
    endpoint: &ServerEndpoint,
    username: &str,
    credential: &Credential,
) -> Result<Option<AsyncSmtpConnection>> {
    let Some(trusted_certificate) = &endpoint.trusted_certificate else {
        return Ok(None);
    };
    let mut connection = unverified_connection(endpoint).await.map_err(map_error)?;
    let presented = connection.peer_certificate().map_err(map_error)?;
    if mail_tls::fingerprint(&presented) != *trusted_certificate {
        connection.abort().await;
        return Ok(None);
    }
    let (secret, mechanisms): (&str, &[Mechanism]) = match credential {
        Credential::Password(password) => (password, DEFAULT_MECHANISMS),
        Credential::AccessToken(token) | Credential::OAuthBearer(token) => {
            (token, &[Mechanism::Xoauth2])
        }
    };
    let credentials = Credentials::new(username.to_owned(), secret.to_owned());
    connection
        .auth(mechanisms, &credentials)
        .await
        .map_err(map_error)?;
    Ok(Some(connection))
}

async fn transport_error(
    endpoint: &ServerEndpoint,
    error: lettre::transport::smtp::Error,
    capture_timeout: Duration,
) -> Error {
    if !mail_tls::is_untrusted(&error) {
        return map_error(error);
    }
    let capture = async {
        let mut connection = unverified_connection(endpoint).await.ok()?;
        let presented = connection.peer_certificate().ok();
        connection.abort().await;
        presented
    };
    match tokio::time::timeout(capture_timeout, capture).await {
        Ok(Some(der)) => Error::UntrustedCertificate(Box::new(UntrustedCertificate {
            server: ServerKind::Smtp,
            host: endpoint.host.clone(),
            port: endpoint.port,
            certificate: mail_tls::certificate_info(&der),
            previously_trusted: endpoint.trusted_certificate.is_some(),
        })),
        _ => map_error(error),
    }
}

fn map_error(error: lettre::transport::smtp::Error) -> Error {
    if error.is_permanent() {
        let message = error.to_string();
        if error
            .status()
            .is_some_and(|code| code.to_string().starts_with("53"))
        {
            return rejection(message);
        }
        return Error::Server(message);
    }

    Error::Network(error.to_string())
}

fn rejection(message: String) -> Error {
    if message.contains("5.7.139") {
        Error::Server(message)
    } else {
        Error::Auth
    }
}

pub async fn verify(
    endpoint: &ServerEndpoint,
    username: &str,
    credential: &Credential,
) -> Result<()> {
    let connected = match pinned_connection(endpoint, username, credential).await? {
        Some(mut connection) => {
            let connected = connection.test_connected().await;
            connection.quit().await.map_err(map_error)?;
            connected
        }
        None => match transport(endpoint, username, credential)?
            .test_connection()
            .await
        {
            Ok(connected) => connected,
            Err(error) => return Err(transport_error(endpoint, error, CAPTURE_TIMEOUT).await),
        },
    };
    if connected {
        Ok(())
    } else {
        Err(Error::Network("SMTP server unreachable".into()))
    }
}

pub async fn send(
    endpoint: &ServerEndpoint,
    username: &str,
    credential: &Credential,
    envelope_from: &str,
    recipients: &[String],
    raw: &[u8],
) -> Result<()> {
    let parse = |address: &str| {
        address
            .parse()
            .map_err(|_| Error::InvalidInput(format!("invalid address: {address}")))
    };
    let recipients = recipients
        .iter()
        .map(|address| parse(address))
        .collect::<Result<Vec<_>>>()?;
    let envelope = Envelope::new(Some(parse(envelope_from)?), recipients)
        .map_err(|error| Error::InvalidInput(error.to_string()))?;
    match pinned_connection(endpoint, username, credential).await? {
        Some(mut connection) => {
            connection.send(&envelope, raw).await.map_err(map_error)?;
            connection.abort().await;
        }
        None => {
            if let Err(error) = transport(endpoint, username, credential)?
                .send_raw(&envelope, raw)
                .await
            {
                return Err(transport_error(endpoint, error, CAPTURE_TIMEOUT).await);
            }
        }
    }
    Ok(())
}

#[cfg(test)]
#[path = "../../../tests/proto_smtp/lib.rs"]
mod tests;
