use std::sync::{Mutex, MutexGuard};

use mail_model::{
    Authentication, Error, Result, ServerKind, SyncErrorKind, SyncStatus, UntrustedCertificate,
};
use mail_store::Store;

use crate::Engine;
use crate::operations::SEND_KIND;

#[derive(Default)]
pub struct CertificateBlocks {
    pub imap: Mutex<Option<UntrustedCertificate>>,
    pub smtp: Mutex<Option<UntrustedCertificate>>,
}

impl CertificateBlocks {
    fn slot(&self, server: ServerKind) -> MutexGuard<'_, Option<UntrustedCertificate>> {
        match server {
            ServerKind::Imap => &self.imap,
            ServerKind::Smtp => &self.smtp,
        }
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn held(&self, server: ServerKind) -> Option<UntrustedCertificate> {
        self.slot(server).clone()
    }

    pub fn holds(&self, server: ServerKind) -> bool {
        self.slot(server).is_some()
    }

    pub fn any(&self) -> bool {
        self.holds(ServerKind::Imap) || self.holds(ServerKind::Smtp)
    }

    pub fn hold(&self, certificate: UntrustedCertificate) {
        let server = certificate.server;
        *self.slot(server) = Some(certificate);
    }

    pub fn clear(&self) {
        *self.slot(ServerKind::Imap) = None;
        *self.slot(ServerKind::Smtp) = None;
    }

    pub fn next_unblocked_retry_at(&self, store: &Store, account_id: &str) -> Result<Option<i64>> {
        match (self.holds(ServerKind::Imap), self.holds(ServerKind::Smtp)) {
            (false, false) => store.next_operation_retry_at(account_id),
            (true, true) => Ok(None),
            (imap_blocked, _) => {
                store.next_operation_retry_at_by_kind(account_id, SEND_KIND, imap_blocked)
            }
        }
    }

    pub fn blocked_status(&self) -> Option<SyncStatus> {
        self.held(ServerKind::Imap)
            .or_else(|| self.held(ServerKind::Smtp))
            .map(|certificate| untrusted_status(Box::new(certificate)))
    }
}

impl Engine {
    pub async fn trust_certificate(
        &self,
        account_id: &str,
        server: ServerKind,
        sha256: &str,
    ) -> Result<()> {
        let account = self.store.account(account_id)?;
        if account.authentication != Authentication::Password {
            return Err(Error::InvalidInput(
                "only password accounts trust certificates".into(),
            ));
        }
        let (trusted, other, other_server) = match server {
            ServerKind::Imap => (&account.imap, &account.smtp, ServerKind::Smtp),
            ServerKind::Smtp => (&account.smtp, &account.imap, ServerKind::Imap),
        };
        let other_block = self
            .accounts()
            .get(account_id)
            .and_then(|handle| handle.blocks.held(other_server));
        self.store
            .set_trusted_certificate(account_id, server, Some(sha256))?;
        let still_blocked = CertificateBlocks::default();
        match other_block {
            Some(block)
                if block.certificate.sha256 == sha256
                    && other.host.eq_ignore_ascii_case(&trusted.host) =>
            {
                self.store
                    .set_trusted_certificate(account_id, other_server, Some(sha256))?;
            }
            Some(block) => still_blocked.hold(block),
            None => {}
        }
        self.restart_account(account_id, still_blocked)
    }
}

pub fn untrusted_as_network(error: Error) -> Error {
    match error {
        Error::UntrustedCertificate(_) => Error::Network(error.to_string()),
        other => other,
    }
}

pub fn trust_offered(authentication: Authentication, error: Error) -> Error {
    if authentication == Authentication::Password {
        error
    } else {
        untrusted_as_network(error)
    }
}

pub fn untrusted_status(certificate: Box<UntrustedCertificate>) -> SyncStatus {
    SyncStatus::Failed {
        kind: SyncErrorKind::UntrustedCertificate,
        message: Error::UntrustedCertificate(certificate.clone()).to_string(),
        certificate: Some(certificate),
    }
}

pub fn server_of(kind: &str) -> ServerKind {
    if kind == SEND_KIND {
        ServerKind::Smtp
    } else {
        ServerKind::Imap
    }
}

#[cfg(test)]
#[path = "../../../tests/mail_sync/certificates.rs"]
mod tests;
