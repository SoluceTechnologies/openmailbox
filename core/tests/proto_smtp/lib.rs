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
