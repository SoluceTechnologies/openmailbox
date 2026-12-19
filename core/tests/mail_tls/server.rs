use std::ops::Range;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime};

use mail_model::Security;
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

pub type Commands = Arc<Mutex<Vec<String>>>;

pub struct Served {
    pub port: u16,
    pub der: Vec<u8>,
    #[allow(dead_code)]
    pub commands: Commands,
    #[allow(dead_code)]
    pub connections: Arc<AtomicUsize>,
}

#[derive(Clone, Copy, PartialEq)]
enum Dialogue {
    Handshake,
    ImapTls,
    ImapStartTls,
    Smtp(Security),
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

#[allow(dead_code)]
pub async fn serve_imap_tls(
    authority: Option<&Authority>,
    names: &[&str],
    validity: Range<SystemTime>,
) -> Served {
    serve_dialogue(Dialogue::ImapTls, authority, names, validity).await
}

#[allow(dead_code)]
pub async fn serve_imap_starttls(
    authority: Option<&Authority>,
    names: &[&str],
    validity: Range<SystemTime>,
) -> Served {
    serve_dialogue(Dialogue::ImapStartTls, authority, names, validity).await
}

#[allow(dead_code)]
pub async fn serve_smtp(
    authority: Option<&Authority>,
    names: &[&str],
    validity: Range<SystemTime>,
    security: Security,
) -> Served {
    serve_dialogue(Dialogue::Smtp(security), authority, names, validity).await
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
    let commands = Commands::default();
    let connections = Arc::new(AtomicUsize::new(0));
    let session_commands = Arc::clone(&commands);
    let accepted = Arc::clone(&connections);
    tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            accepted.fetch_add(1, Ordering::SeqCst);
            let acceptor = acceptor.clone();
            let commands = Arc::clone(&session_commands);
            tokio::spawn(async move {
                let _ = converse(dialogue, acceptor, stream, commands).await;
            });
        }
    });
    Served {
        port,
        der,
        commands,
        connections,
    }
}

fn record(commands: &Commands, verb: &str) -> String {
    let verb = verb.to_ascii_uppercase();
    commands.lock().unwrap().push(verb.clone());
    verb
}

async fn read_line(stream: &mut TcpStream) -> std::io::Result<String> {
    let mut line = Vec::new();
    while !line.ends_with(b"\r\n") {
        line.push(stream.read_u8().await?);
    }
    Ok(String::from_utf8_lossy(&line).trim_end().to_owned())
}

async fn converse(
    dialogue: Dialogue,
    acceptor: TlsAcceptor,
    mut stream: TcpStream,
    commands: Commands,
) -> std::io::Result<()> {
    if let Dialogue::Smtp(security) = dialogue {
        return converse_smtp(security, acceptor, stream, commands).await;
    }
    if dialogue == Dialogue::ImapStartTls {
        stream.write_all(b"* OK ready\r\n").await?;
        let line = read_line(&mut stream).await?;
        let verb = record(&commands, line.split(' ').nth(1).unwrap_or_default());
        if verb != "STARTTLS" {
            return Err(std::io::Error::other(format!("{verb} before STARTTLS")));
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
        let verb = record(&commands, command.split(' ').next().unwrap_or_default());
        let reply = match verb.as_str() {
            "LOGIN" => format!("{tag} OK LOGIN completed\r\n"),
            "CAPABILITY" => format!("* CAPABILITY IMAP4rev1\r\n{tag} OK CAPABILITY completed\r\n"),
            "LIST" => {
                format!("* LIST (\\HasNoChildren) \"/\" INBOX\r\n{tag} OK LIST completed\r\n")
            }
            "STATUS" => format!(
                "* STATUS INBOX (MESSAGES 0 UNSEEN 0 UIDNEXT 1 UIDVALIDITY 1)\r\n{tag} OK STATUS completed\r\n"
            ),
            "SELECT" => format!(
                "* 0 EXISTS\r\n* OK [UIDVALIDITY 1] valid\r\n* OK [UIDNEXT 1] next\r\n{tag} OK [READ-WRITE] SELECT completed\r\n"
            ),
            "UID" if command.contains(" SEARCH ") => {
                format!("* SEARCH\r\n{tag} OK SEARCH completed\r\n")
            }
            "UID" | "NOOP" => format!("{tag} OK {verb} completed\r\n"),
            _ => format!("{tag} BAD unknown command\r\n"),
        };
        writer.write_all(reply.as_bytes()).await?;
    }
    Ok(())
}

async fn converse_smtp(
    security: Security,
    acceptor: TlsAcceptor,
    mut stream: TcpStream,
    commands: Commands,
) -> std::io::Result<()> {
    if security == Security::StartTls {
        stream.write_all(b"220 localhost ready\r\n").await?;
        loop {
            let line = read_line(&mut stream).await?;
            match record(&commands, line.split(' ').next().unwrap_or_default()).as_str() {
                "EHLO" => {
                    stream
                        .write_all(b"250-localhost\r\n250-STARTTLS\r\n250 AUTH PLAIN\r\n")
                        .await?
                }
                "STARTTLS" => break,
                verb => return Err(std::io::Error::other(format!("{verb} before STARTTLS"))),
            }
        }
        stream.write_all(b"220 ready to start TLS\r\n").await?;
    }
    let mut stream = acceptor.accept(stream).await?;
    if security == Security::Tls {
        stream.write_all(b"220 localhost ready\r\n").await?;
    }
    let (reader, mut writer) = tokio::io::split(stream);
    let mut lines = BufReader::new(reader).lines();
    while let Some(line) = lines.next_line().await? {
        let reply: &[u8] =
            match record(&commands, line.split(' ').next().unwrap_or_default()).as_str() {
                "EHLO" => b"250-localhost\r\n250 AUTH PLAIN\r\n",
                "AUTH" => b"235 2.7.0 authenticated\r\n",
                "DATA" => {
                    writer.write_all(b"354 end with a dot\r\n").await?;
                    while lines.next_line().await?.is_some_and(|line| line != ".") {}
                    b"250 2.0.0 queued\r\n"
                }
                "QUIT" => b"221 2.0.0 bye\r\n",
                _ => b"250 2.0.0 ok\r\n",
            };
        writer.write_all(reply).await?;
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
