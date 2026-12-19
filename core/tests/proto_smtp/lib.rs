use std::sync::LazyLock;

use super::*;

#[test]
fn smtp_auth_disabled_is_a_server_error() {
    let disabled =
        "5.7.139 Authentication unsuccessful, SmtpClientAuthentication is disabled for the Tenant.";
    assert!(matches!(rejection(disabled.into()), Error::Server(message) if message == disabled));
    assert!(matches!(
        rejection("5.7.8 Username and Password not accepted".into()),
        Error::Auth
    ));
}

#[path = "../mail_tls/server.rs"]
mod tls_server;

#[tokio::test]
async fn an_untrusted_server_is_refused_with_the_verdict_of_the_shared_verifier() {
    let authority = tls_server::authority();
    let port = tls_server::serve(&authority, tls_server::validity(-1, 3649)).await;
    let verdict = tls_server::handshake(mail_tls::client_config(), port, "localhost")
        .await
        .unwrap_err()
        .to_string();
    assert!(verdict.starts_with("invalid peer certificate"), "{verdict}");
    let endpoint = ServerEndpoint {
        host: "localhost".into(),
        port,
        security: Security::Tls,
        trusted_certificate: None,
    };
    let credential = Credential::Password("secret".into());
    let Err(Error::Network(message)) = verify(&endpoint, "alice@example.com", &credential).await
    else {
        panic!("the handshake must fail");
    };
    assert!(message.ends_with(&verdict), "{message}");
}

fn localhost(port: u16, security: Security, trusted_certificate: Option<String>) -> ServerEndpoint {
    ServerEndpoint {
        host: "localhost".into(),
        port,
        security,
        trusted_certificate,
    }
}

fn password() -> Credential {
    Credential::Password("secret".into())
}

async fn send_hello(endpoint: &ServerEndpoint) -> Result<()> {
    send(
        endpoint,
        "alice@example.com",
        &password(),
        "alice@example.com",
        &["bob@example.com".into()],
        b"Subject: Hello\r\n\r\nHello Bob\r\n",
    )
    .await
}

fn take_commands(served: &tls_server::Served) -> Vec<String> {
    std::mem::take(&mut *served.commands.lock().unwrap())
}

#[tokio::test]
async fn an_untrusted_smtp_certificate_is_reported_without_authenticating() {
    for security in [Security::Tls, Security::StartTls] {
        let served =
            tls_server::serve_smtp(None, &["localhost"], tls_server::validity(-1, 30), security)
                .await;
        let error = verify(
            &localhost(served.port, security, None),
            "alice@example.com",
            &password(),
        )
        .await
        .err();
        let Some(Error::UntrustedCertificate(found)) = &error else {
            panic!("{security:?}: {error:?}");
        };
        assert_eq!(found.server, mail_model::ServerKind::Smtp);
        assert_eq!(found.host, "localhost");
        assert_eq!(found.port, served.port);
        assert_eq!(found.certificate.sha256, mail_tls::fingerprint(&served.der));
        assert!(!found.previously_trusted);
        let commands = take_commands(&served);
        assert!(!commands.contains(&"AUTH".into()), "{commands:?}");
    }
}

#[tokio::test]
async fn a_pinned_smtp_certificate_authenticates_and_sends() {
    for security in [Security::Tls, Security::StartTls] {
        let served = tls_server::serve_smtp(
            None,
            &["mail.example.org"],
            tls_server::validity(-1, 30),
            security,
        )
        .await;
        let pin = mail_tls::fingerprint(&served.der);
        let endpoint = localhost(served.port, security, Some(pin));
        let verified = verify(&endpoint, "alice@example.com", &password()).await;
        assert!(verified.is_ok(), "{security:?}: {verified:?}");
        let commands = take_commands(&served);
        assert!(commands.contains(&"AUTH".into()), "{commands:?}");
        let sent = send_hello(&endpoint).await;
        assert!(sent.is_ok(), "{security:?}: {sent:?}");
        let commands = take_commands(&served);
        let position = |verb: &str| commands.iter().position(|command| command == verb);
        assert!(
            position("AUTH").is_some() && position("AUTH") < position("DATA"),
            "{commands:?}"
        );
    }
}

#[tokio::test]
async fn a_changed_smtp_certificate_sends_nothing() {
    for security in [Security::Tls, Security::StartTls] {
        let served =
            tls_server::serve_smtp(None, &["localhost"], tls_server::validity(-1, 30), security)
                .await;
        let pin = mail_tls::fingerprint(b"the certificate trusted before");
        let error = send_hello(&localhost(served.port, security, Some(pin)))
            .await
            .err();
        let Some(Error::UntrustedCertificate(found)) = &error else {
            panic!("{security:?}: {error:?}");
        };
        assert_eq!(found.server, mail_model::ServerKind::Smtp);
        assert_eq!(found.certificate.sha256, mail_tls::fingerprint(&served.der));
        assert!(found.previously_trusted);
        let commands = take_commands(&served);
        assert!(
            !commands
                .iter()
                .any(|command| ["AUTH", "MAIL", "DATA"].contains(&command.as_str())),
            "{commands:?}"
        );
    }
}

#[tokio::test]
async fn an_untrusted_smtp_certificate_that_cannot_be_read_again_keeps_the_network_error() {
    let (acceptor, _) = tls_server::acceptor(None, &["localhost"], tls_server::validity(-1, 30));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        let (stream, _) = listener.accept().await.unwrap();
        drop(listener);
        let _ = acceptor.accept(stream).await;
    });
    let result = verify(
        &localhost(port, Security::Tls, None),
        "alice@example.com",
        &password(),
    )
    .await;
    let Err(Error::Network(message)) = &result else {
        panic!("{result:?}");
    };
    assert!(message.contains("invalid peer certificate"), "{message}");
}

#[tokio::test]
async fn a_stalled_certificate_capture_keeps_the_network_error() {
    let (acceptor, _) = tls_server::acceptor(None, &["localhost"], tls_server::validity(-1, 30));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        let (refused, _) = listener.accept().await.unwrap();
        let _ = acceptor.accept(refused).await;
        let (_stalled, _) = listener.accept().await.unwrap();
        std::future::pending::<()>().await;
    });
    let endpoint = localhost(port, Security::Tls, None);
    let error = transport(&endpoint, "alice@example.com", &password())
        .unwrap()
        .test_connection()
        .await
        .unwrap_err();
    let refused = tokio::time::timeout(
        Duration::from_secs(5),
        transport_error(&endpoint, error, Duration::from_millis(200)),
    )
    .await
    .expect("the capture must give up");
    let Error::Network(message) = &refused else {
        panic!("{refused:?}");
    };
    assert!(message.contains("invalid peer certificate"), "{message}");
}

static DEVICE_AUTHORITY: LazyLock<tls_server::Authority> = LazyLock::new(|| {
    let authority = tls_server::authority();
    mail_tls::trust_device_roots(authority.pem().as_bytes());
    authority
});

#[tokio::test]
async fn a_valid_smtp_certificate_still_sends_despite_a_stale_pin() {
    for security in [Security::Tls, Security::StartTls] {
        let served = tls_server::serve_smtp(
            Some(&DEVICE_AUTHORITY),
            &["localhost"],
            tls_server::validity(-1, 799),
            security,
        )
        .await;
        let stale_pin = mail_tls::fingerprint(b"stale");
        let sent = send_hello(&localhost(served.port, security, Some(stale_pin))).await;
        assert!(sent.is_ok(), "{security:?}: {sent:?}");
        let commands = take_commands(&served);
        let position = |verb: &str| commands.iter().position(|command| command == verb);
        assert!(
            position("AUTH").is_some() && position("AUTH") < position("DATA"),
            "{security:?}: {commands:?}"
        );
    }
}
