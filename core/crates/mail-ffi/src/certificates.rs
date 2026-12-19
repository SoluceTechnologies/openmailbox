#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum ServerKind {
    Imap,
    Smtp,
}

#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct CertificateInfo {
    pub sha256: String,
    pub subject: String,
    pub issuer: String,
    pub not_before: Option<f64>,
    pub not_after: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct UntrustedCertificate {
    pub server: ServerKind,
    pub host: String,
    pub port: u16,
    pub certificate: CertificateInfo,
    pub previously_trusted: bool,
}

impl From<mail_model::ServerKind> for ServerKind {
    fn from(kind: mail_model::ServerKind) -> ServerKind {
        match kind {
            mail_model::ServerKind::Imap => ServerKind::Imap,
            mail_model::ServerKind::Smtp => ServerKind::Smtp,
        }
    }
}

impl From<ServerKind> for mail_model::ServerKind {
    fn from(kind: ServerKind) -> mail_model::ServerKind {
        match kind {
            ServerKind::Imap => mail_model::ServerKind::Imap,
            ServerKind::Smtp => mail_model::ServerKind::Smtp,
        }
    }
}

impl From<mail_model::CertificateInfo> for CertificateInfo {
    fn from(info: mail_model::CertificateInfo) -> CertificateInfo {
        CertificateInfo {
            sha256: info.sha256,
            subject: info.subject,
            issuer: info.issuer,
            not_before: info.not_before.map(|at| at as f64),
            not_after: info.not_after.map(|at| at as f64),
        }
    }
}

impl From<mail_model::UntrustedCertificate> for UntrustedCertificate {
    fn from(untrusted: mail_model::UntrustedCertificate) -> UntrustedCertificate {
        UntrustedCertificate {
            server: untrusted.server.into(),
            host: untrusted.host,
            port: untrusted.port,
            certificate: untrusted.certificate.into(),
            previously_trusted: untrusted.previously_trusted,
        }
    }
}
