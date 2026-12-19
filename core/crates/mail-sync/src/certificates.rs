use std::sync::{Mutex, MutexGuard};

use mail_model::{
    Authentication, Error, Result, ServerKind, SyncErrorKind, SyncStatus, UntrustedCertificate,
};
use mail_store::Store;

use crate::Engine;
use crate::operations::SEND_KIND;

#[derive(Default)]
pub struct BlockedServers {
    imap: Mutex<Option<UntrustedCertificate>>,
    smtp: Mutex<Option<UntrustedCertificate>>,
}

impl BlockedServers {
    fn slot(&self, server: ServerKind) -> MutexGuard<'_, Option<UntrustedCertificate>> {
        match server {
            ServerKind::Imap => &self.imap,
            ServerKind::Smtp => &self.smtp,
        }
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn certificate(&self, server: ServerKind) -> Option<UntrustedCertificate> {
        self.slot(server).clone()
    }

    pub fn contains(&self, server: ServerKind) -> bool {
        self.slot(server).is_some()
    }

    pub fn is_empty(&self) -> bool {
        !self.contains(ServerKind::Imap) && !self.contains(ServerKind::Smtp)
    }

    pub fn insert(&self, certificate: UntrustedCertificate) {
        let server = certificate.server;
        *self.slot(server) = Some(certificate);
    }

    pub fn clear(&self) {
        *self.slot(ServerKind::Imap) = None;
        *self.slot(ServerKind::Smtp) = None;
    }

    pub fn next_retry_at(
        &self,
        store: &Store,
        account_id: &str,
        imap_resumes_at: i64,
    ) -> Result<Option<i64>> {
        let imap = if self.contains(ServerKind::Imap) {
            None
        } else {
            store
                .next_operation_retry_at_except_kind(account_id, SEND_KIND)?
                .map(|retry_at| retry_at.max(imap_resumes_at))
        };
        let smtp = if self.contains(ServerKind::Smtp) {
            None
        } else {
            store.next_operation_retry_at_of_kind(account_id, SEND_KIND)?
        };
        Ok(imap.into_iter().chain(smtp).min())
    }

    pub fn untrusted_status(&self) -> Option<SyncStatus> {
        self.certificate(ServerKind::Imap)
            .or_else(|| self.certificate(ServerKind::Smtp))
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
        let (trusted_endpoint, other_endpoint, other_server) = match server {
            ServerKind::Imap => (&account.imap, &account.smtp, ServerKind::Smtp),
            ServerKind::Smtp => (&account.smtp, &account.imap, ServerKind::Imap),
        };
        let other_untrusted = self
            .accounts()
            .get(account_id)
            .and_then(|handle| handle.blocked_servers.certificate(other_server));
        self.store
            .set_trusted_certificate(account_id, server, Some(sha256))?;
        let still_blocked = BlockedServers::default();
        match other_untrusted {
            Some(untrusted)
                if untrusted.certificate.sha256 == sha256
                    && other_endpoint
                        .host
                        .eq_ignore_ascii_case(&trusted_endpoint.host) =>
            {
                self.store
                    .set_trusted_certificate(account_id, other_server, Some(sha256))?;
            }
            Some(untrusted) => still_blocked.insert(untrusted),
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

pub fn untrusted_as_network_for_oauth(authentication: Authentication, error: Error) -> Error {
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

pub fn server_for_operation(kind: &str) -> ServerKind {
    if kind == SEND_KIND {
        ServerKind::Smtp
    } else {
        ServerKind::Imap
    }
}

#[cfg(test)]
#[path = "../../../tests/mail_sync/certificates.rs"]
mod tests;
