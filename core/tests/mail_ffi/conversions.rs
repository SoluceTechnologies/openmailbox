use super::*;

fn sample_untrusted() -> mail_model::UntrustedCertificate {
    mail_model::UntrustedCertificate {
        server: mail_model::ServerKind::Smtp,
        host: "smtp.example.com".into(),
        port: 587,
        certificate: mail_model::CertificateInfo {
            sha256: "ab".repeat(32),
            subject: "CN=smtp.example.com".into(),
            issuer: "CN=Example CA".into(),
            not_before: Some(1_700_000_000_000),
            not_after: None,
        },
        previously_trusted: true,
    }
}

#[test]
fn server_endpoint_keeps_its_pin_in_both_directions() {
    let endpoint = ServerEndpoint {
        host: "imap.example.com".into(),
        port: 993,
        security: Security::Tls,
        trusted_certificate: Some("cd".repeat(32)),
    };
    let model: mail_model::ServerEndpoint = endpoint.into();
    assert_eq!(model.trusted_certificate, Some("cd".repeat(32)));
    let back: ServerEndpoint = model.into();
    assert_eq!(back.trusted_certificate, Some("cd".repeat(32)));
}

#[test]
fn untrusted_certificate_error_keeps_its_fields() {
    let error: CoreError =
        mail_model::Error::UntrustedCertificate(Box::new(sample_untrusted())).into();
    let CoreError::UntrustedCertificate { certificate } = error else {
        panic!("expected an untrusted certificate error");
    };
    assert_eq!(certificate.server, ServerKind::Smtp);
    assert_eq!(certificate.host, "smtp.example.com");
    assert_eq!(certificate.port, 587);
    assert!(certificate.previously_trusted);
    assert_eq!(certificate.certificate.sha256, "ab".repeat(32));
    assert_eq!(
        certificate.certificate.not_before,
        Some(1_700_000_000_000.0)
    );
    assert_eq!(certificate.certificate.not_after, None);
}

#[test]
fn failed_status_carries_the_certificate() {
    let status: SyncStatus = mail_model::SyncStatus::Failed {
        kind: mail_model::SyncErrorKind::UntrustedCertificate,
        message: "untrusted".into(),
        certificate: Some(Box::new(sample_untrusted())),
    }
    .into();
    let SyncStatus::Failed {
        kind, certificate, ..
    } = status
    else {
        panic!("expected a failed status");
    };
    assert!(matches!(kind, SyncErrorKind::UntrustedCertificate));
    assert_eq!(certificate.map(|found| found.port), Some(587));
}
