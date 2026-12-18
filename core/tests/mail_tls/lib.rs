use super::*;

#[path = "server.rs"]
mod server;

static DEVICE_AUTHORITY: LazyLock<server::Authority> = LazyLock::new(|| {
    let authority = server::authority();
    trust_device_roots(authority.pem().as_bytes());
    authority
});

fn trusting(roots: Vec<CertificateDer<'static>>) -> Arc<ClientConfig> {
    Arc::new(client_config_with(platform_verifier(roots.clone()), roots))
}

fn is_refused(error: &std::io::Error) -> bool {
    error.to_string().starts_with("invalid peer certificate")
}

#[tokio::test]
async fn a_server_signed_by_an_extra_root_is_trusted() {
    let authority = server::authority();
    let port = server::serve(&authority, server::validity(-1, 799)).await;
    server::handshake(trusting(vec![authority.der().clone()]), port, "localhost")
        .await
        .unwrap();
}

#[tokio::test]
async fn a_server_signed_by_an_unknown_authority_is_refused() {
    let port = server::serve(&server::authority(), server::validity(-1, 799)).await;
    let error = server::handshake(trusting(Vec::new()), port, "localhost")
        .await
        .unwrap_err();
    assert!(is_refused(&error), "{error}");
}

#[cfg(target_vendor = "apple")]
#[tokio::test]
async fn the_system_rules_apply_to_a_server_signed_by_an_extra_root() {
    let authority = server::authority();
    let port = server::serve(&authority, server::validity(-1, 3649)).await;
    let error = server::handshake(trusting(vec![authority.der().clone()]), port, "localhost")
        .await
        .unwrap_err();
    assert!(is_refused(&error), "{error}");
}

#[tokio::test]
async fn the_shared_config_trusts_the_device_roots() {
    let port = server::serve(&DEVICE_AUTHORITY, server::validity(-1, 799)).await;
    server::handshake(client_config(), port, "localhost")
        .await
        .unwrap();
}

#[tokio::test]
async fn the_shared_config_refuses_a_certificate_for_another_host() {
    let port = server::serve(&DEVICE_AUTHORITY, server::validity(-1, 799)).await;
    server::handshake(client_config(), port, "localhost")
        .await
        .unwrap();
    let error = server::handshake(client_config(), port, "mail.example.org")
        .await
        .unwrap_err();
    assert!(is_refused(&error), "{error}");
}

#[tokio::test]
async fn the_shared_config_refuses_an_expired_certificate() {
    let current = server::serve(&DEVICE_AUTHORITY, server::validity(-30, 30)).await;
    server::handshake(client_config(), current, "localhost")
        .await
        .unwrap();
    let expired = server::serve(&DEVICE_AUTHORITY, server::validity(-30, -1)).await;
    let error = server::handshake(client_config(), expired, "localhost")
        .await
        .unwrap_err();
    assert!(is_refused(&error), "{error}");
}

#[tokio::test]
async fn without_the_platform_verifier_the_bundled_roots_and_the_device_roots_are_trusted() {
    let authority = server::authority();
    let device_roots = pem_roots(authority.pem().as_bytes());
    assert_eq!(
        root_store(device_roots.clone()).roots.len(),
        webpki_roots::TLS_SERVER_ROOTS.len() + 1
    );
    let port = server::serve(&authority, server::validity(-1, 3649)).await;
    let with_device_roots = Arc::new(client_config_with(None, device_roots));
    server::handshake(with_device_roots, port, "localhost")
        .await
        .unwrap();
    let bundled_only = Arc::new(client_config_with(None, Vec::new()));
    let error = server::handshake(bundled_only, port, "localhost")
        .await
        .unwrap_err();
    assert!(is_refused(&error), "{error}");
}

#[test]
fn device_roots_skip_what_is_not_a_certificate() {
    let authority = server::authority();
    let pem = format!(
        "-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n{}",
        authority.pem()
    );
    assert_eq!(pem_roots(pem.as_bytes()), vec![authority.der().clone()]);
}

#[cfg(feature = "test-ca")]
#[test]
fn the_compiled_test_authority_is_an_extra_root() {
    let pem = env!("OPENMAILBOX_TEST_CA");
    let authority = CertificateDer::from_pem_slice(pem.as_bytes()).unwrap();
    assert!(extra_roots().contains(&authority));
}
