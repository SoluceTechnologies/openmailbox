use super::*;

#[path = "server.rs"]
mod server;

fn trusting(roots: Vec<CertificateDer<'static>>) -> Arc<ClientConfig> {
    let verifier = platform_verifier(roots.clone()).map(Arc::new);
    Arc::new(client_config_with(verifier, roots))
}

#[tokio::test]
async fn a_server_signed_by_an_extra_root_is_trusted() {
    let (port, authority) = server::serve(800).await;
    server::handshake(trusting(vec![authority]), port)
        .await
        .unwrap();
}

#[tokio::test]
async fn a_server_signed_by_an_unknown_authority_is_refused() {
    let (port, _) = server::serve(800).await;
    let error = server::handshake(trusting(Vec::new()), port)
        .await
        .unwrap_err();
    assert!(
        error.to_string().starts_with("invalid peer certificate"),
        "{error}"
    );
}

#[cfg(target_vendor = "apple")]
#[tokio::test]
async fn the_system_rules_apply_to_a_server_signed_by_an_extra_root() {
    let (port, authority) = server::serve(3650).await;
    let error = server::handshake(trusting(vec![authority]), port)
        .await
        .unwrap_err();
    assert!(
        error.to_string().starts_with("invalid peer certificate"),
        "{error}"
    );
}

#[tokio::test]
async fn without_the_platform_verifier_the_bundled_roots_and_extra_roots_are_trusted() {
    let (port, authority) = server::serve(3650).await;
    server::handshake(Arc::new(client_config_with(None, vec![authority])), port)
        .await
        .unwrap();
    let (port, _) = server::serve(800).await;
    let error = server::handshake(Arc::new(client_config_with(None, Vec::new())), port)
        .await
        .unwrap_err();
    assert!(
        error.to_string().starts_with("invalid peer certificate"),
        "{error}"
    );
}

#[cfg(feature = "test-ca")]
#[test]
fn the_compiled_test_authority_is_the_extra_root() {
    let compiled = usize::from(option_env!("OPENMAILBOX_TEST_CA").is_some());
    assert_eq!(extra_roots().len(), compiled);
}
