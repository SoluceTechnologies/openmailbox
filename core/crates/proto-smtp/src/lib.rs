use std::time::Duration;

use lettre::address::Envelope;
use lettre::transport::smtp::authentication::{Credentials, Mechanism};
use lettre::transport::smtp::client::{Certificate, CertificateStore, Tls, TlsParameters};
use lettre::{AsyncSmtpTransport, AsyncTransport, Tokio1Executor};
use mail_model::{Credential, Error, Result, Security, ServerEndpoint};

const TIMEOUT: Duration = Duration::from_secs(60);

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
    let connected = transport(endpoint, username, credential)?
        .test_connection()
        .await
        .map_err(map_error)?;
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
    transport(endpoint, username, credential)?
        .send_raw(&envelope, raw)
        .await
        .map_err(map_error)?;
    Ok(())
}

#[cfg(test)]
#[path = "../../../tests/proto_smtp/lib.rs"]
mod tests;
