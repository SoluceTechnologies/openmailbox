use std::sync::{Arc, LazyLock, OnceLock};

use rustls::client::danger::ServerCertVerifier;
use rustls::crypto::CryptoProvider;
use rustls::pki_types::CertificateDer;
use rustls::pki_types::pem::PemObject;
use rustls::{ClientConfig, RootCertStore};

static DEVICE_ROOTS: OnceLock<Vec<CertificateDer<'static>>> = OnceLock::new();

static CLIENT_CONFIG: LazyLock<Arc<ClientConfig>> = LazyLock::new(shared_client_config);

static CLIENT_CONFIG_WITH_DEVICE_ROOTS: OnceLock<Arc<ClientConfig>> = OnceLock::new();

static PLATFORM_VERIFIER_AVAILABLE: LazyLock<bool> =
    LazyLock::new(|| platform_verifier(extra_roots()).is_some());

pub fn client_config() -> Arc<ClientConfig> {
    let config = match DEVICE_ROOTS.get() {
        Some(_) => CLIENT_CONFIG_WITH_DEVICE_ROOTS.get_or_init(shared_client_config),
        None => &CLIENT_CONFIG,
    };
    Arc::clone(config)
}

pub fn uses_platform_verifier() -> bool {
    *PLATFORM_VERIFIER_AVAILABLE
}

pub fn extra_roots() -> Vec<CertificateDer<'static>> {
    let mut roots = test_roots();
    roots.extend(DEVICE_ROOTS.get().into_iter().flatten().cloned());
    roots
}

pub fn trust_device_roots(pem: &[u8]) {
    let _ = DEVICE_ROOTS.set(pem_roots(pem));
}

fn test_roots() -> Vec<CertificateDer<'static>> {
    #[cfg(feature = "test-ca")]
    if let Some(pem) = option_env!("OPENMAILBOX_TEST_CA") {
        return pem_roots(pem.as_bytes());
    }
    Vec::new()
}

fn pem_roots(pem: &[u8]) -> Vec<CertificateDer<'static>> {
    CertificateDer::pem_slice_iter(pem)
        .flatten()
        .filter(|root| RootCertStore::empty().add(root.clone()).is_ok())
        .collect()
}

fn provider() -> Arc<CryptoProvider> {
    Arc::new(rustls::crypto::ring::default_provider())
}

fn shared_client_config() -> Arc<ClientConfig> {
    let roots = extra_roots();
    Arc::new(client_config_with(platform_verifier(roots.clone()), roots))
}

#[cfg(not(target_os = "android"))]
fn platform_verifier(
    extra_roots: Vec<CertificateDer<'static>>,
) -> Option<Arc<dyn ServerCertVerifier>> {
    let verifier =
        rustls_platform_verifier::Verifier::new_with_extra_roots(extra_roots, provider()).ok()?;
    Some(Arc::new(verifier))
}

#[cfg(target_os = "android")]
fn platform_verifier(
    _extra_roots: Vec<CertificateDer<'static>>,
) -> Option<Arc<dyn ServerCertVerifier>> {
    None
}

fn client_config_with(
    verifier: Option<Arc<dyn ServerCertVerifier>>,
    extra_roots: Vec<CertificateDer<'static>>,
) -> ClientConfig {
    let builder = ClientConfig::builder_with_provider(provider())
        .with_safe_default_protocol_versions()
        .expect("ring supports the default protocol versions");
    match verifier {
        Some(verifier) => builder
            .dangerous()
            .with_custom_certificate_verifier(verifier),
        None => builder.with_root_certificates(root_store(extra_roots)),
    }
    .with_no_client_auth()
}

fn root_store(extra_roots: Vec<CertificateDer<'static>>) -> RootCertStore {
    let mut roots = RootCertStore {
        roots: webpki_roots::TLS_SERVER_ROOTS.to_vec(),
    };
    roots.add_parsable_certificates(extra_roots);
    roots
}

#[cfg(test)]
#[path = "../../../tests/mail_tls/lib.rs"]
mod tests;
