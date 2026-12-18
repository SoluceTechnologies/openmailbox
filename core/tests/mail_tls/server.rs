#![allow(dead_code)]

use std::ops::Range;
use std::sync::Arc;
use std::time::{Duration, SystemTime};

use rcgen::{
    BasicConstraints, CertificateParams, CertifiedIssuer, DnType, ExtendedKeyUsagePurpose, IsCa,
    KeyPair, KeyUsagePurpose,
};
use tokio::net::{TcpListener, TcpStream};
use tokio_rustls::rustls::pki_types::{PrivateKeyDer, ServerName};
use tokio_rustls::rustls::{ClientConfig, ServerConfig};
use tokio_rustls::{TlsAcceptor, TlsConnector};

const DAY: Duration = Duration::from_secs(24 * 60 * 60);

pub type Authority = CertifiedIssuer<'static, KeyPair>;

pub fn authority() -> Authority {
    let mut params = CertificateParams::default();
    params.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
    params.key_usages = vec![KeyUsagePurpose::KeyCertSign, KeyUsagePurpose::CrlSign];
    params
        .distinguished_name
        .push(DnType::CommonName, "Open Mailbox test authority");
    CertifiedIssuer::self_signed(params, KeyPair::generate().unwrap()).unwrap()
}

pub fn validity(from_days: i32, until_days: i32) -> Range<SystemTime> {
    let now = SystemTime::now();
    let at = |days: i32| match u32::try_from(days) {
        Ok(ahead) => now + DAY * ahead,
        Err(_) => now - DAY * days.unsigned_abs(),
    };
    at(from_days)..at(until_days)
}

pub struct Served {
    pub port: u16,
    pub der: Vec<u8>,
}

pub async fn serve(authority: &Authority, validity: Range<SystemTime>) -> u16 {
    serve_certificate(Some(authority), &["localhost"], validity)
        .await
        .port
}

pub async fn serve_certificate(
    authority: Option<&Authority>,
    names: &[&str],
    validity: Range<SystemTime>,
) -> Served {
    let server_key = KeyPair::generate().unwrap();
    let names = names
        .iter()
        .map(|name| name.to_string())
        .collect::<Vec<_>>();
    let mut server_params = CertificateParams::new(names).unwrap();
    server_params.not_before = validity.start.into();
    server_params.not_after = validity.end.into();
    server_params.extended_key_usages = vec![ExtendedKeyUsagePurpose::ServerAuth];
    let certificate = match authority {
        Some(authority) => server_params.signed_by(&server_key, authority).unwrap(),
        None => server_params.self_signed(&server_key).unwrap(),
    };

    let provider = Arc::new(tokio_rustls::rustls::crypto::ring::default_provider());
    let config = ServerConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .unwrap()
        .with_no_client_auth()
        .with_single_cert(
            vec![certificate.der().clone()],
            PrivateKeyDer::try_from(server_key.serialize_der()).unwrap(),
        )
        .unwrap();
    let acceptor = TlsAcceptor::from(Arc::new(config));
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            let acceptor = acceptor.clone();
            tokio::spawn(async move {
                let _ = acceptor.accept(stream).await;
            });
        }
    });
    Served {
        port,
        der: certificate.der().to_vec(),
    }
}

pub async fn handshake(
    config: Arc<ClientConfig>,
    port: u16,
    server_name: &str,
) -> std::io::Result<()> {
    let stream = TcpStream::connect(("127.0.0.1", port)).await?;
    let server_name = ServerName::try_from(server_name.to_owned()).unwrap();
    TlsConnector::from(config)
        .connect(server_name, stream)
        .await
        .map(drop)
}
