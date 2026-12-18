#![allow(dead_code)]

use std::ops::Range;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, SystemTime};

use rcgen::{
    BasicConstraints, CertificateParams, CertifiedIssuer, DnType, ExtendedKeyUsagePurpose, IsCa,
    KeyPair, KeyUsagePurpose,
};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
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
    pub logged_in: Arc<AtomicBool>,
}

#[derive(Clone, Copy, PartialEq)]
enum Dialogue {
    Handshake,
    ImapTls,
    ImapStartTls,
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
    serve_dialogue(Dialogue::Handshake, authority, names, validity).await
}

pub async fn serve_imap_tls(
    authority: Option<&Authority>,
    names: &[&str],
    validity: Range<SystemTime>,
) -> Served {
    serve_dialogue(Dialogue::ImapTls, authority, names, validity).await
}

pub async fn serve_imap_starttls(
    authority: Option<&Authority>,
    names: &[&str],
    validity: Range<SystemTime>,
) -> Served {
    serve_dialogue(Dialogue::ImapStartTls, authority, names, validity).await
}

pub fn acceptor(
    authority: Option<&Authority>,
    names: &[&str],
    validity: Range<SystemTime>,
) -> (TlsAcceptor, Vec<u8>) {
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
    (
        TlsAcceptor::from(Arc::new(config)),
        certificate.der().to_vec(),
    )
}

async fn serve_dialogue(
    dialogue: Dialogue,
    authority: Option<&Authority>,
    names: &[&str],
    validity: Range<SystemTime>,
) -> Served {
    let (acceptor, der) = acceptor(authority, names, validity);
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let logged_in = Arc::new(AtomicBool::new(false));
    let session_logged_in = Arc::clone(&logged_in);
    tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            let acceptor = acceptor.clone();
            let logged_in = Arc::clone(&session_logged_in);
            tokio::spawn(async move {
                let _ = converse(dialogue, acceptor, stream, logged_in).await;
            });
        }
    });
    Served {
        port,
        der,
        logged_in,
    }
}

async fn converse(
    dialogue: Dialogue,
    acceptor: TlsAcceptor,
    mut stream: TcpStream,
    logged_in: Arc<AtomicBool>,
) -> std::io::Result<()> {
    if dialogue == Dialogue::ImapStartTls {
        stream.write_all(b"* OK ready\r\n").await?;
        let mut command = Vec::new();
        while !command.ends_with(b"\r\n") {
            command.push(stream.read_u8().await?);
        }
        stream.write_all(b"a0 OK begin TLS\r\n").await?;
    }
    let mut stream = acceptor.accept(stream).await?;
    if dialogue == Dialogue::Handshake {
        return Ok(());
    }
    if dialogue == Dialogue::ImapTls {
        stream.write_all(b"* OK ready\r\n").await?;
    }
    let (reader, mut writer) = tokio::io::split(stream);
    let mut lines = BufReader::new(reader).lines();
    while let Some(line) = lines.next_line().await? {
        let (tag, command) = line.split_once(' ').unwrap_or((line.as_str(), ""));
        let verb = command
            .split(' ')
            .next()
            .unwrap_or_default()
            .to_ascii_uppercase();
        let reply = match verb.as_str() {
            "LOGIN" => {
                logged_in.store(true, Ordering::SeqCst);
                format!("{tag} OK LOGIN completed\r\n")
            }
            "CAPABILITY" => format!("* CAPABILITY IMAP4rev1\r\n{tag} OK CAPABILITY completed\r\n"),
            _ => format!("{tag} BAD unknown command\r\n"),
        };
        writer.write_all(reply.as_bytes()).await?;
    }
    Ok(())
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
