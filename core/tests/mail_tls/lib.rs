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
fn fingerprint_is_the_lowercase_sha256_of_the_der() {
    let der = server::authority().der().to_vec();
    let hex = fingerprint(&der);
    assert_eq!(hex.len(), 64);
    assert!(
        hex.chars()
            .all(|character| matches!(character, '0'..='9' | 'a'..='f')),
        "{hex}"
    );
    let bytes = (0..hex.len())
        .step_by(2)
        .map(|index| u8::from_str_radix(&hex[index..index + 2], 16).unwrap())
        .collect::<Vec<_>>();
    assert_eq!(
        bytes,
        ring::digest::digest(&ring::digest::SHA256, &der).as_ref()
    );
}

#[test]
fn certificate_info_reads_names_and_dates() {
    let authority = server::authority();
    let mut params = rcgen::CertificateParams::new(vec!["mail.example".to_owned()]).unwrap();
    params
        .distinguished_name
        .push(rcgen::DnType::CommonName, "mail.example");
    params.not_before = rcgen::date_time_ymd(2026, 1, 1);
    params.not_after = rcgen::date_time_ymd(2030, 1, 1);
    let leaf = params
        .signed_by(&rcgen::KeyPair::generate().unwrap(), &authority)
        .unwrap();
    let info = certificate_info(leaf.der());
    assert_eq!(info.sha256, fingerprint(leaf.der()));
    assert!(info.subject.contains("mail.example"), "{}", info.subject);
    assert!(
        info.issuer.contains("Open Mailbox test authority"),
        "{}",
        info.issuer
    );
    assert_eq!(info.not_before, Some(1_767_225_600_000));
    assert_eq!(info.not_after, Some(1_893_456_000_000));
}

#[test]
fn certificate_info_of_garbage_keeps_the_fingerprint() {
    assert_eq!(
        certificate_info(b"nope"),
        CertificateInfo {
            sha256: fingerprint(b"nope"),
            subject: String::new(),
            issuer: String::new(),
            not_before: None,
            not_after: None,
        }
    );
}

#[tokio::test]
async fn a_pinned_leaf_is_accepted_even_with_another_name() {
    let served =
        server::serve_certificate(None, &["other.example"], server::validity(-1, 30)).await;
    let error = server::handshake(client_config(), served.port, "localhost")
        .await
        .unwrap_err();
    assert!(is_untrusted(&error), "{error}");
    let pinned = client_config_for(Some(&fingerprint(&served.der)));
    server::handshake(pinned, served.port, "localhost")
        .await
        .unwrap();
}

#[tokio::test]
async fn another_leaf_is_refused_despite_a_pin() {
    let served = server::serve_certificate(None, &["localhost"], server::validity(-1, 30)).await;
    let other = server::authority();
    let pinned = client_config_for(Some(&fingerprint(other.der())));
    let error = server::handshake(pinned, served.port, "localhost")
        .await
        .unwrap_err();
    assert!(is_untrusted(&error), "{error}");
}

#[tokio::test]
async fn a_verifiable_certificate_passes_with_an_unrelated_pin() {
    let served = server::serve_certificate(
        Some(&DEVICE_AUTHORITY),
        &["localhost"],
        server::validity(-1, 799),
    )
    .await;
    let pinned = client_config_for(Some(&fingerprint(b"unrelated")));
    server::handshake(pinned, served.port, "localhost")
        .await
        .unwrap();
}

#[test]
fn an_unpinned_endpoint_shares_the_cached_config() {
    LazyLock::force(&DEVICE_AUTHORITY);
    assert!(Arc::ptr_eq(&client_config_for(None), &client_config()));
}

#[test]
fn a_pinned_config_is_reused_for_the_same_fingerprint() {
    LazyLock::force(&DEVICE_AUTHORITY);
    let pin = fingerprint(b"pinned");
    let other_pin = fingerprint(b"other");
    assert!(Arc::ptr_eq(
        &client_config_for(Some(&pin)),
        &client_config_for(Some(&pin))
    ));
    assert!(!Arc::ptr_eq(
        &client_config_for(Some(&pin)),
        &client_config_for(Some(&other_pin))
    ));
}

#[tokio::test]
async fn the_capturing_config_returns_the_leaf_and_fails() {
    let served = server::serve_certificate(
        Some(&DEVICE_AUTHORITY),
        &["localhost"],
        server::validity(-1, 799),
    )
    .await;
    let (capturing, presented) = capturing_config();
    server::handshake(capturing, served.port, "localhost")
        .await
        .unwrap_err();
    assert_eq!(
        presented.lock().unwrap().as_deref(),
        Some(served.der.as_slice())
    );
}

#[test]
fn a_revoked_certificate_is_not_untrusted() {
    let untrusted = std::io::Error::other(rustls::Error::InvalidCertificate(
        CertificateError::UnknownIssuer,
    ));
    let revoked =
        std::io::Error::other(rustls::Error::InvalidCertificate(CertificateError::Revoked));
    assert!(is_untrusted(&untrusted));
    assert!(!is_untrusted(&revoked));
    assert!(!is_untrusted(&std::io::Error::other("connection reset")));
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
