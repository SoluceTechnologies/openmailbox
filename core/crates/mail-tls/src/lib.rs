use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex, OnceLock, PoisonError};
use std::time::Duration;

use mail_model::{CertificateInfo, Error, ServerEndpoint, ServerKind, UntrustedCertificate};
use rustls::client::WebPkiServerVerifier;
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::crypto::CryptoProvider;
use rustls::pki_types::pem::PemObject;
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::{
    CertificateError, ClientConfig, DigitallySignedStruct, RootCertStore, SignatureScheme,
};

static DEVICE_ROOTS: OnceLock<Vec<CertificateDer<'static>>> = OnceLock::new();

static CLIENT_CONFIG: LazyLock<Arc<ClientConfig>> = LazyLock::new(shared_client_config);

static CLIENT_CONFIG_WITH_DEVICE_ROOTS: OnceLock<Arc<ClientConfig>> = OnceLock::new();

static VERIFIER: LazyLock<Arc<dyn ServerCertVerifier>> = LazyLock::new(shared_verifier);

static VERIFIER_WITH_DEVICE_ROOTS: OnceLock<Arc<dyn ServerCertVerifier>> = OnceLock::new();

static PINNED_CONFIGS: LazyLock<Mutex<HashMap<String, Arc<ClientConfig>>>> =
    LazyLock::new(Default::default);

static PINNED_CONFIGS_WITH_DEVICE_ROOTS: LazyLock<Mutex<HashMap<String, Arc<ClientConfig>>>> =
    LazyLock::new(Default::default);

static PLATFORM_VERIFIER_AVAILABLE: LazyLock<bool> =
    LazyLock::new(|| platform_verifier(extra_roots()).is_some());

pub fn client_config() -> Arc<ClientConfig> {
    let config = match DEVICE_ROOTS.get() {
        Some(_) => CLIENT_CONFIG_WITH_DEVICE_ROOTS.get_or_init(shared_client_config),
        None => &CLIENT_CONFIG,
    };
    Arc::clone(config)
}

pub fn client_config_for(trusted_certificate: Option<&str>) -> Arc<ClientConfig> {
    match trusted_certificate {
        Some(trusted_certificate) => pinned_config(trusted_certificate),
        None => client_config(),
    }
}

fn pinned_config(trusted_certificate: &str) -> Arc<ClientConfig> {
    let configs = match DEVICE_ROOTS.get() {
        Some(_) => &PINNED_CONFIGS_WITH_DEVICE_ROOTS,
        None => &PINNED_CONFIGS,
    };
    let mut configs = configs.lock().unwrap_or_else(PoisonError::into_inner);
    if let Some(config) = configs.get(trusted_certificate) {
        return Arc::clone(config);
    }
    let config = checking_config(CertificateCheck::Pinned(trusted_certificate.to_owned()));
    configs.insert(trusted_certificate.to_owned(), Arc::clone(&config));
    config
}

pub type PresentedCertificate = Arc<Mutex<Option<Vec<u8>>>>;

pub const CAPTURE_TIMEOUT: Duration = Duration::from_secs(10);

pub fn capturing_config() -> (Arc<ClientConfig>, PresentedCertificate) {
    let presented = Arc::new(Mutex::new(None));
    let config = checking_config(CertificateCheck::Capture(Arc::clone(&presented)));
    (config, presented)
}

pub fn fingerprint(der: &[u8]) -> String {
    ring::digest::digest(&ring::digest::SHA256, der)
        .as_ref()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

pub fn certificate_info(der: &[u8]) -> CertificateInfo {
    let sha256 = fingerprint(der);
    match x509_parser::parse_x509_certificate(der) {
        Ok((_, certificate)) => CertificateInfo {
            sha256,
            subject: certificate.subject().to_string(),
            issuer: certificate.issuer().to_string(),
            not_before: Some(certificate.validity().not_before.timestamp() * 1000),
            not_after: Some(certificate.validity().not_after.timestamp() * 1000),
        },
        Err(_) => CertificateInfo {
            sha256,
            subject: String::new(),
            issuer: String::new(),
            not_before: None,
            not_after: None,
        },
    }
}

pub fn untrusted_certificate_error(
    server: ServerKind,
    endpoint: &ServerEndpoint,
    der: &[u8],
) -> Error {
    Error::UntrustedCertificate(Box::new(UntrustedCertificate {
        server,
        host: endpoint.host.clone(),
        port: endpoint.port,
        certificate: certificate_info(der),
        previously_trusted: endpoint.trusted_certificate.is_some(),
    }))
}

pub fn is_untrusted(error: &(dyn std::error::Error + 'static)) -> bool {
    let mut current = Some(error);
    while let Some(error) = current {
        if let Some(rustls::Error::InvalidCertificate(kind)) = error.downcast_ref() {
            return !matches!(kind, CertificateError::Revoked);
        }
        current = error
            .downcast_ref::<std::io::Error>()
            .and_then(std::io::Error::get_ref)
            .map(|inner| inner as &(dyn std::error::Error + 'static))
            .or_else(|| error.source());
    }
    false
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

fn verifier() -> Arc<dyn ServerCertVerifier> {
    let verifier = match DEVICE_ROOTS.get() {
        Some(_) => VERIFIER_WITH_DEVICE_ROOTS.get_or_init(shared_verifier),
        None => &VERIFIER,
    };
    Arc::clone(verifier)
}

fn shared_verifier() -> Arc<dyn ServerCertVerifier> {
    let roots = extra_roots();
    platform_verifier(roots.clone()).unwrap_or_else(|| {
        WebPkiServerVerifier::builder_with_provider(Arc::new(root_store(roots)), provider())
            .build()
            .expect("the bundled roots build a verifier")
    })
}

fn checking_config(check: CertificateCheck) -> Arc<ClientConfig> {
    let verifier = Arc::new(CheckingVerifier {
        check,
        standard_verifier: verifier(),
    });
    Arc::new(client_config_with(Some(verifier), Vec::new()))
}

#[derive(Debug)]
enum CertificateCheck {
    Pinned(String),
    Capture(PresentedCertificate),
}

#[derive(Debug)]
struct CheckingVerifier {
    check: CertificateCheck,
    standard_verifier: Arc<dyn ServerCertVerifier>,
}

impl ServerCertVerifier for CheckingVerifier {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        intermediates: &[CertificateDer<'_>],
        server_name: &ServerName<'_>,
        ocsp_response: &[u8],
        now: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        match &self.check {
            CertificateCheck::Pinned(trusted_certificate)
                if fingerprint(end_entity) == *trusted_certificate =>
            {
                Ok(ServerCertVerified::assertion())
            }
            CertificateCheck::Pinned(_) => self.standard_verifier.verify_server_cert(
                end_entity,
                intermediates,
                server_name,
                ocsp_response,
                now,
            ),
            CertificateCheck::Capture(presented) => {
                if let Ok(mut presented) = presented.lock() {
                    *presented = Some(end_entity.to_vec());
                }
                Err(rustls::Error::InvalidCertificate(
                    CertificateError::ApplicationVerificationFailure,
                ))
            }
        }
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        certificate: &CertificateDer<'_>,
        signature: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        self.standard_verifier
            .verify_tls12_signature(message, certificate, signature)
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        certificate: &CertificateDer<'_>,
        signature: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        self.standard_verifier
            .verify_tls13_signature(message, certificate, signature)
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.standard_verifier.supported_verify_schemes()
    }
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
