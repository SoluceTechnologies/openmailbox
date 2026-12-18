#[cfg(target_os = "android")]
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock};

use rustls::crypto::CryptoProvider;
use rustls::pki_types::CertificateDer;
use rustls::{ClientConfig, RootCertStore};
use rustls_platform_verifier::Verifier;

#[cfg(target_os = "android")]
static ANDROID_CONTEXT_READY: AtomicBool = AtomicBool::new(false);

static PLATFORM_VERIFIER: LazyLock<Option<Arc<Verifier>>> =
    LazyLock::new(|| platform_verifier(extra_roots()).map(Arc::new));

static CLIENT_CONFIG: LazyLock<Arc<ClientConfig>> =
    LazyLock::new(|| Arc::new(client_config_with(PLATFORM_VERIFIER.clone(), extra_roots())));

pub fn client_config() -> Arc<ClientConfig> {
    Arc::clone(&CLIENT_CONFIG)
}

pub fn uses_platform_verifier() -> bool {
    PLATFORM_VERIFIER.is_some()
}

pub fn extra_roots() -> Vec<CertificateDer<'static>> {
    #[cfg(feature = "test-ca")]
    if let Some(pem) = option_env!("OPENMAILBOX_TEST_CA") {
        use rustls::pki_types::pem::PemObject;
        return CertificateDer::pem_slice_iter(pem.as_bytes())
            .flatten()
            .collect();
    }
    Vec::new()
}

#[cfg(target_os = "android")]
pub fn initialize_android(
    env: &mut jni::Env,
    context: jni::objects::JObject,
) -> jni::errors::Result<()> {
    rustls_platform_verifier::android::init_with_env(env, context)?;
    ANDROID_CONTEXT_READY.store(true, Ordering::Release);
    Ok(())
}

fn provider() -> Arc<CryptoProvider> {
    Arc::new(rustls::crypto::ring::default_provider())
}

#[cfg(not(target_os = "android"))]
fn platform_verifier(extra_roots: Vec<CertificateDer<'static>>) -> Option<Verifier> {
    Verifier::new_with_extra_roots(extra_roots, provider()).ok()
}

#[cfg(target_os = "android")]
fn platform_verifier(extra_roots: Vec<CertificateDer<'static>>) -> Option<Verifier> {
    let ready = ANDROID_CONTEXT_READY.load(Ordering::Acquire) && extra_roots.is_empty();
    ready.then(|| Verifier::new(provider()).ok()).flatten()
}

fn client_config_with(
    verifier: Option<Arc<Verifier>>,
    extra_roots: Vec<CertificateDer<'static>>,
) -> ClientConfig {
    let builder = ClientConfig::builder_with_provider(provider())
        .with_safe_default_protocol_versions()
        .expect("ring supports the default protocol versions");
    match verifier {
        Some(verifier) => builder
            .dangerous()
            .with_custom_certificate_verifier(verifier),
        None => {
            let mut roots = RootCertStore {
                roots: webpki_roots::TLS_SERVER_ROOTS.to_vec(),
            };
            roots.add_parsable_certificates(extra_roots);
            builder.with_root_certificates(roots)
        }
    }
    .with_no_client_auth()
}

#[cfg(test)]
#[path = "../../../tests/mail_tls/lib.rs"]
mod tests;
