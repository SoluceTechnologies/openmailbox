use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::path::PathBuf;
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Arc, RwLock};
use std::time::{Duration, Instant};

use mail_model::{
    Account, Authentication, CoreEvent, Credential, Error, FetchedMessage, Mailbox, MailboxRole,
    RenderedBody, Result, ServerKind, SyncErrorKind, SyncStatus, now_millis,
};
use mail_store::{MailboxSyncState, Store};
use proto_imap::{ImapConnection, MailboxStatus, uid_set};
use tokio::sync::{mpsc, oneshot};

use crate::certificates::{
    BlockedServers, server_for_operation, untrusted_as_network_for_oauth, untrusted_status,
};
use crate::credentials::{self, TokenCache};
use crate::events::Events;
use crate::operations::{self, MAX_ATTEMPTS, Operation, Source};

const FETCH_BATCH_SIZE: usize = 50;
const MESSAGE_ID_SEARCH_BATCH_SIZE: usize = 20;
const RECLASSIFY_BATCHES: usize = 20;
const CONNECTION_IDLE_TIMEOUT: Duration = Duration::from_secs(5 * 60);
const CONNECTION_CHECK_AFTER_MS: i64 = 30 * 1000;
const MAILBOX_LIST_MAX_AGE: Duration = Duration::from_secs(15 * 60);
const FLAG_RESYNC_INTERVAL_MS: i64 = 5 * 60 * 1000;
const ONE_DAY_MS: i64 = 24 * 60 * 60 * 1000;
const ATTACHMENT_CACHE_TTL: Duration = Duration::from_millis(ONE_DAY_MS as u64);
const SYNC_WINDOW_MS: i64 = 30 * ONE_DAY_MS;
const MAX_ACTIVE_MAILBOXES: usize = 5;
const MAX_REFUSALS: u32 = 6;

pub enum Command {
    Sync {
        mailbox_ids: Option<Vec<i64>>,
        force: bool,
    },
    LoadOlder {
        mailbox_id: i64,
    },
    FetchBody {
        email_id: i64,
        reply: oneshot::Sender<Result<RenderedBody>>,
    },
    SaveAttachment {
        email_id: i64,
        index: u32,
        directory: PathBuf,
        reply: oneshot::Sender<Result<String>>,
    },
    SaveSource {
        email_id: i64,
        directory: PathBuf,
        reply: oneshot::Sender<Result<String>>,
    },
    DrainOperations,
    Disconnect,
    SyncInboxes {
        reply: oneshot::Sender<()>,
    },
    SyncAddedFolder {
        mailbox_id: i64,
    },
    Unblock,
}

pub type Secret = Arc<RwLock<Option<String>>>;

pub type Heartbeat = Arc<AtomicI64>;

pub struct Worker {
    pub account: Account,
    pub secret: Secret,
    pub smtp_secret: Secret,
    pub tokens: TokenCache,
    pub store: Arc<Store>,
    pub events: Events,
    pub receiver: mpsc::UnboundedReceiver<Command>,
    pub heartbeat: Heartbeat,
    pub blocked_servers: Arc<BlockedServers>,
    deferred: VecDeque<Command>,
    connection: Option<ImapConnection>,
    connection_used_at: i64,
    active_mailboxes: VecDeque<i64>,
    pin_active_mailboxes: bool,
    mailbox_list_refreshed_at: Option<Instant>,
    failed: bool,
    last_status: Option<SyncStatus>,
    synced_at: Option<i64>,
    operations_paused_until: i64,
    deleted_unread: HashMap<i64, (MailboxStatus, u32)>,
}

impl Worker {
    pub fn new(
        account: Account,
        secret: Secret,
        smtp_secret: Secret,
        tokens: TokenCache,
        store: Arc<Store>,
        events: Events,
        receiver: mpsc::UnboundedReceiver<Command>,
    ) -> Worker {
        Worker {
            account,
            secret,
            smtp_secret,
            tokens,
            store,
            events,
            receiver,
            heartbeat: Heartbeat::default(),
            blocked_servers: Arc::default(),
            deferred: VecDeque::new(),
            connection: None,
            connection_used_at: 0,
            active_mailboxes: VecDeque::new(),
            pin_active_mailboxes: true,
            mailbox_list_refreshed_at: None,
            failed: false,
            last_status: None,
            synced_at: None,
            operations_paused_until: 0,
            deleted_unread: HashMap::new(),
        }
    }

    pub async fn run(mut self) {
        loop {
            let command = match self.deferred.pop_front() {
                Some(command) => command,
                None => {
                    let retry_delay = self.next_retry_delay();
                    let idle_delay = idle_disconnect_delay(self.connection_used_at, now_millis());
                    tokio::select! {
                        command = self.receiver.recv() => match command {
                            Some(command) => command,
                            None => break,
                        },
                        _ = tokio::time::sleep(retry_delay.unwrap_or_default()), if retry_delay.is_some() => Command::DrainOperations,
                        _ = tokio::time::sleep(idle_delay), if self.connection.is_some() => Command::Disconnect,
                    }
                }
            };
            self.beat();
            self.handle(command).await;
            self.heartbeat.store(0, Ordering::SeqCst);
        }
        self.disconnect().await;
    }

    fn beat(&self) {
        self.heartbeat.store(now_millis(), Ordering::SeqCst);
    }

    async fn handle(&mut self, command: Command) {
        match command {
            Command::Sync { mailbox_ids, force } => {
                let mut targets = mailbox_ids;
                let mut force = force;
                while let Some(position) = self
                    .deferred
                    .iter()
                    .position(|queued| matches!(queued, Command::Sync { .. }))
                {
                    if let Some(Command::Sync {
                        mailbox_ids: queued_ids,
                        force: queued_force,
                    }) = self.deferred.remove(position)
                    {
                        force |= queued_force;
                        targets = match (targets, queued_ids) {
                            (Some(mut ids), Some(queued_ids)) => {
                                ids.extend(queued_ids);
                                Some(ids)
                            }
                            _ => None,
                        };
                    }
                }
                self.sync(targets, force).await;
            }
            Command::LoadOlder { mailbox_id } => {
                if let Ok(mut state) = self.store.mailbox_sync_state(mailbox_id) {
                    let start = state
                        .sync_since
                        .unwrap_or_else(|| now_millis() - SYNC_WINDOW_MS);
                    state.sync_since = Some(start - SYNC_WINDOW_MS);
                    state.synced_at = None;
                    if self
                        .store
                        .save_mailbox_sync_state(mailbox_id, &state)
                        .is_ok()
                    {
                        self.sync(Some(vec![mailbox_id]), true).await;
                    }
                }
            }
            Command::DrainOperations => match self.drain_operations().await {
                Ok(refresh) if !refresh.is_empty() => self.sync(Some(refresh), false).await,
                Ok(_) => {}
                Err(error) => self.report(error),
            },
            Command::Disconnect => self.disconnect().await,
            Command::SyncInboxes { reply } => {
                self.sync_unpinned(self.inbox_syncs()).await;
                let _ = reply.send(());
            }
            Command::SyncAddedFolder { mailbox_id } => {
                self.sync_unpinned(vec![(Some(vec![mailbox_id]), true)])
                    .await;
            }
            urgent => self.handle_urgent(urgent).await,
        }
    }

    async fn handle_urgent(&mut self, command: Command) {
        match command {
            Command::FetchBody { email_id, reply } => {
                let mut result = self.fetch_body(email_id).await;
                if retry_on_new_connection(&result) {
                    self.connection = None;
                    result = self.fetch_body(email_id).await;
                }
                if let Err(error) = &result {
                    self.forget_connection_on(error);
                }
                let _ = reply.send(result);
            }
            Command::SaveAttachment {
                email_id,
                index,
                directory,
                reply,
            } => {
                let mut result = self
                    .save_attachment(email_id, index, directory.clone())
                    .await;
                if retry_on_new_connection(&result) {
                    self.connection = None;
                    result = self.save_attachment(email_id, index, directory).await;
                }
                if let Err(error) = &result {
                    self.forget_connection_on(error);
                }
                let _ = reply.send(result);
            }
            Command::SaveSource {
                email_id,
                directory,
                reply,
            } => {
                let mut result = self.save_source(email_id, directory.clone()).await;
                if retry_on_new_connection(&result) {
                    self.connection = None;
                    result = self.save_source(email_id, directory).await;
                }
                if let Err(error) = &result {
                    self.forget_connection_on(error);
                }
                let _ = reply.send(result);
            }
            Command::Unblock => self.blocked_servers.clear(),
            other => self.deferred.push_back(other),
        }
    }

    async fn serve_urgent(&mut self) {
        while let Ok(command) = self.receiver.try_recv() {
            match command {
                Command::DrainOperations => {
                    if let Ok(refresh) = self.drain_operations().await
                        && !refresh.is_empty()
                    {
                        self.deferred.push_back(Command::Sync {
                            mailbox_ids: Some(refresh),
                            force: false,
                        });
                    }
                }
                command @ (Command::FetchBody { .. }
                | Command::SaveAttachment { .. }
                | Command::SaveSource { .. }
                | Command::Unblock) => self.handle_urgent(command).await,
                other => self.deferred.push_back(other),
            }
        }
    }

    fn next_retry_delay(&self) -> Option<Duration> {
        let retry_at = self
            .blocked_servers
            .next_retry_at(&self.store, &self.account.id, self.operations_paused_until)
            .ok()
            .flatten()?;
        Some(Duration::from_millis(
            retry_at.saturating_sub(now_millis()).max(0) as u64,
        ))
    }

    async fn credential(&self) -> Result<Credential> {
        credentials::credential(&self.account, &self.secret, &self.tokens, &self.events).await
    }

    async fn smtp_credential(&self) -> Result<Credential> {
        let smtp_secret = self
            .smtp_secret
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone();
        match smtp_secret {
            Some(secret) => Ok(Credential::Password(secret)),
            None => self.credential().await,
        }
    }

    fn has_secret(&self) -> bool {
        self.secret
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .is_some()
    }

    fn keep_connection(&mut self, connection: ImapConnection) {
        self.connection = Some(connection);
        self.connection_used_at = now_millis();
    }

    async fn take_connection(&mut self) -> Result<ImapConnection> {
        if let Some(mut connection) = self.connection.take() {
            let idle = now_millis() - self.connection_used_at > CONNECTION_CHECK_AFTER_MS;
            if !idle || connection.noop().await.is_ok() {
                return Ok(connection);
            }
        }
        if let Some(certificate) = self.blocked_servers.certificate(ServerKind::Imap) {
            return Err(Error::UntrustedCertificate(Box::new(certificate)));
        }
        let credential = self.credential().await?;
        proto_imap::connect(&self.account.imap, &self.account.username, &credential)
            .await
            .map_err(|error| untrusted_as_network_for_oauth(self.account.authentication, error))
    }

    fn forget_connection_on(&mut self, error: &Error) {
        if breaks_connection(error) {
            self.connection = None;
        }
    }

    async fn disconnect(&mut self) {
        if let Some(connection) = self.connection.take() {
            connection.logout().await;
        }
    }

    fn set_status(&mut self, status: SyncStatus) {
        if self.last_status.as_ref() == Some(&status) {
            return;
        }
        self.last_status = Some(status.clone());
        self.events.emit(CoreEvent::SyncState {
            account_id: self.account.id.clone(),
            status,
        });
    }

    fn report(&mut self, error: Error) {
        self.forget_connection_on(&error);
        let status = match error {
            Error::UntrustedCertificate(certificate) => {
                self.blocked_servers.insert((*certificate).clone());
                untrusted_status(certificate)
            }
            Error::Auth => {
                self.events.emit(CoreEvent::AuthRequired {
                    account_id: self.account.id.clone(),
                });
                failed_status(SyncErrorKind::Auth, Error::Auth.to_string())
            }
            Error::Network(message) => failed_status(SyncErrorKind::Network, message),
            other => failed_status(SyncErrorKind::Server, other.to_string()),
        };
        self.failed = true;
        self.set_status(status);
    }

    fn report_success(&mut self) {
        self.failed = false;
        let status = self
            .blocked_servers
            .untrusted_status()
            .unwrap_or(SyncStatus::Idle {
                last_synced_at: self.synced_at,
            });
        self.set_status(status);
    }

    async fn sync(&mut self, mailbox_ids: Option<Vec<i64>>, force: bool) {
        if !self.has_secret() {
            return;
        }
        if let Some(certificate) = self.blocked_servers.certificate(ServerKind::Imap) {
            self.report(Error::UntrustedCertificate(Box::new(certificate)));
            return;
        }
        self.set_status(SyncStatus::Syncing);
        let mut result = self.sync_once(mailbox_ids.clone(), force).await;
        if matches!(result, Err(Error::Network(_) | Error::Server(_))) {
            self.connection = None;
            result = self.sync_once(mailbox_ids, force).await;
        }
        match result {
            Ok(()) => {
                self.synced_at = Some(now_millis());
                self.report_success();
            }
            Err(error) => self.report(error),
        }
    }

    async fn sync_once(&mut self, mailbox_ids: Option<Vec<i64>>, force: bool) -> Result<()> {
        self.drain_operations().await?;
        let stale_list = self
            .mailbox_list_refreshed_at
            .is_none_or(|at| at.elapsed() > MAILBOX_LIST_MAX_AGE);
        if force || stale_list {
            self.refresh_mailbox_list().await?;
        }
        let mut unfinished = Vec::new();
        let targets = self.targets(mailbox_ids)?;
        for mailbox in &targets {
            if !self
                .sync_mailbox(mailbox, force, Some(FETCH_BATCH_SIZE))
                .await?
            {
                unfinished.push(mailbox);
            }
        }
        for mailbox in unfinished {
            self.sync_mailbox(mailbox, force, None).await?;
        }
        for mailbox in &targets {
            if mailbox.role == Some(MailboxRole::Inbox) {
                self.reclassify_older_messages(mailbox).await?;
            }
        }
        Ok(())
    }

    async fn refresh_mailbox_list(&mut self) -> Result<()> {
        let mut connection = self.take_connection().await?;
        let remote_mailboxes = connection.list_mailboxes().await;
        self.keep_connection(connection);
        self.store
            .replace_mailboxes(&self.account.id, &remote_mailboxes?)?;
        self.mailbox_list_refreshed_at = Some(Instant::now());
        self.events.emit(CoreEvent::AccountsChanged);
        Ok(())
    }

    async fn sync_unpinned(&mut self, syncs: Vec<(Option<Vec<i64>>, bool)>) {
        self.pin_active_mailboxes = false;
        for (ids, force) in syncs {
            self.sync(ids, force).await;
            if self.failed {
                break;
            }
        }
        self.pin_active_mailboxes = true;
    }

    fn inbox_syncs(&self) -> Vec<(Option<Vec<i64>>, bool)> {
        let Ok(Some(inbox)) = self
            .store
            .mailbox_by_role(&self.account.id, MailboxRole::Inbox)
        else {
            return vec![(None, true)];
        };
        let mut syncs = vec![(Some(vec![inbox.id]), true)];
        let folder_ids: Vec<i64> = self
            .store
            .list_mailboxes(Some(&self.account.id))
            .unwrap_or_default()
            .into_iter()
            .filter(|mailbox| mailbox.in_unified && mailbox.selectable)
            .map(|mailbox| mailbox.id)
            .collect();
        if !folder_ids.is_empty() {
            syncs.push((Some(folder_ids), false));
        }
        syncs
    }

    fn targets(&mut self, mailbox_ids: Option<Vec<i64>>) -> Result<Vec<Mailbox>> {
        let mailboxes = self.store.list_mailboxes(Some(&self.account.id))?;
        if let Some(ids) = mailbox_ids {
            if self.pin_active_mailboxes {
                for id in &ids {
                    self.active_mailboxes.retain(|active| active != id);
                    self.active_mailboxes.push_front(*id);
                }
                self.active_mailboxes.truncate(MAX_ACTIVE_MAILBOXES);
            }
            return Ok(mailboxes
                .into_iter()
                .filter(|mailbox| ids.contains(&mailbox.id) && mailbox.selectable)
                .collect());
        }
        Ok(mailboxes
            .into_iter()
            .filter(|mailbox| mailbox.selectable)
            .filter(|mailbox| {
                mailbox
                    .role
                    .is_some_and(MailboxRole::is_synced_in_background)
                    || mailbox.in_unified
                    || self.active_mailboxes.contains(&mailbox.id)
            })
            .collect())
    }

    async fn with_imap<T>(
        &mut self,
        remote_name: Option<&str>,
        action: impl AsyncFnOnce(&mut ImapConnection) -> Result<T>,
    ) -> Result<T> {
        let mut connection = self.take_connection().await?;
        let result = async {
            if let Some(remote_name) = remote_name {
                connection.ensure_selected(remote_name).await?;
            }
            action(&mut connection).await
        }
        .await;
        self.beat();
        if !result.as_ref().is_err_and(breaks_connection) {
            self.keep_connection(connection);
        }
        result
    }

    async fn reclassify_older_messages(&mut self, mailbox: &Mailbox) -> Result<()> {
        for _ in 0..RECLASSIFY_BATCHES {
            let uids = self
                .store
                .uids_with_unknown_signals(mailbox.id, FETCH_BATCH_SIZE)?;
            if uids.is_empty() {
                break;
            }
            let summaries = self
                .with_imap(Some(&mailbox.remote_name), async |connection| {
                    connection.fetch_summaries(&uids).await
                })
                .await?;
            let messages: Vec<FetchedMessage> =
                summaries.into_iter().map(fetched_message).collect();
            if self
                .store
                .reclassify(&self.account.id, mailbox.id, &uids, &messages)?
            {
                self.events.mailboxes_changed([mailbox.id]);
            }
            self.serve_urgent().await;
        }
        Ok(())
    }

    async fn count_unread(
        &mut self,
        mailbox: &Mailbox,
        status: &MailboxStatus,
        flags_due: bool,
    ) -> Result<u32> {
        if status.unseen == 0 {
            return Ok(0);
        }
        let flags_tracked = status.highest_modseq.is_some() || !flags_due;
        if let Some((counted, deleted)) = self.deleted_unread.get(&mailbox.id)
            && flags_tracked
            && counted == status
        {
            return Ok(status.unseen.saturating_sub(*deleted));
        }
        let deleted = match self
            .with_imap(Some(&mailbox.remote_name), async |connection| {
                connection.count_unseen_deleted().await
            })
            .await
        {
            Err(Error::Server(_)) => 0,
            deleted => deleted?,
        };
        self.deleted_unread.insert(mailbox.id, (*status, deleted));
        Ok(status.unseen.saturating_sub(deleted))
    }

    async fn sync_mailbox(
        &mut self,
        mailbox: &Mailbox,
        force: bool,
        page: Option<usize>,
    ) -> Result<bool> {
        let remote_name = mailbox.remote_name.as_str();
        let known_unread = self.store.mailbox(mailbox.id)?.unread_count;
        let (status, condstore) = self
            .with_imap(None, async |connection| {
                Ok((
                    connection.status(remote_name).await?,
                    connection.capabilities.condstore,
                ))
            })
            .await?;
        let state = self.store.mailbox_sync_state(mailbox.id)?;
        let flags_due = force
            || state
                .synced_at
                .is_none_or(|at| now_millis() - at >= FLAG_RESYNC_INTERVAL_MS);
        let unread = self.count_unread(mailbox, &status, flags_due).await?;
        if self
            .store
            .set_mailbox_counts(mailbox.id, status.messages, unread, known_unread)?
        {
            self.events.mailboxes_changed([mailbox.id]);
        }
        let mut window_start = state
            .sync_since
            .unwrap_or_else(|| now_millis() - SYNC_WINDOW_MS);
        let flags_unchanged = match (condstore, status.highest_modseq) {
            (true, Some(modseq)) => state.highest_modseq == Some(modseq),
            _ => !flags_due,
        };
        let unchanged = state.synced_at.is_some()
            && status.uid_next.is_some()
            && state.uidvalidity == status.uid_validity
            && state.uidnext == status.uid_next
            && flags_unchanged
            && (status.messages == 0 || !self.store.local_uids(mailbox.id)?.is_empty());
        if unchanged {
            return Ok(true);
        }

        let selected = self
            .with_imap(None, async |connection| {
                connection.select(remote_name).await
            })
            .await?;
        let same_validity =
            state.uidvalidity.is_some() && state.uidvalidity == selected.uid_validity;
        if state.uidvalidity.is_some() && !same_validity {
            self.store
                .remove_uids(mailbox.id, &self.store.local_uids(mailbox.id)?)?;
        }
        let local_uids: HashSet<u32> = self.store.local_uids(mailbox.id)?.into_iter().collect();
        if local_uids.is_empty() && selected.messages > 0 {
            let first_of_page = selected
                .messages
                .saturating_sub(FETCH_BATCH_SIZE as u32 - 1)
                .max(1);
            let date = self
                .with_imap(Some(remote_name), async |connection| {
                    connection.internal_date(first_of_page).await
                })
                .await?;
            if let Some(date) = date {
                window_start = window_start.min(date - ONE_DAY_MS);
            }
        }
        let older_uids = self
            .store
            .local_uids_received_before(mailbox.id, window_start + ONE_DAY_MS)?;
        let server_uids: HashSet<u32> = self
            .with_imap(Some(remote_name), async |connection| {
                connection.search_since(window_start, &older_uids).await
            })
            .await?
            .into_iter()
            .collect();
        let removed: Vec<u32> = local_uids.difference(&server_uids).copied().collect();
        self.store.remove_uids(mailbox.id, &removed)?;
        let held = operations::held_uids(&self.store, &self.account.id, mailbox.id)?;
        let mut new_uids: Vec<u32> = server_uids
            .difference(&local_uids)
            .filter(|uid| !held.contains(uid))
            .copied()
            .collect();
        new_uids.sort_unstable_by(|left, right| right.cmp(left));
        let unfinished = page.is_some_and(|page| new_uids.len() > page);
        if let Some(page) = page {
            new_uids.truncate(page);
        }
        for batch in new_uids.chunks(FETCH_BATCH_SIZE) {
            let summaries = self
                .with_imap(Some(remote_name), async |connection| {
                    connection.fetch_summaries(batch).await
                })
                .await?;
            let messages: Vec<FetchedMessage> = summaries
                .into_iter()
                .filter(|summary| !summary.flags.deleted)
                .map(fetched_message)
                .collect();
            self.store
                .insert_messages(&self.account.id, mailbox.id, &messages)?;
            self.events.mailboxes_changed([mailbox.id]);
            self.serve_urgent().await;
        }
        if unfinished {
            return Ok(false);
        }

        let known_uids: Vec<u32> = local_uids.intersection(&server_uids).copied().collect();
        let changed_since = state.highest_modseq.filter(|_| condstore && same_validity);
        let flag_updates = match changed_since {
            Some(modseq) => {
                self.with_imap(Some(remote_name), async |connection| {
                    connection.fetch_flags("1:*", Some(modseq)).await
                })
                .await?
            }
            None if !known_uids.is_empty() => {
                let set = uid_set(&known_uids);
                self.with_imap(Some(remote_name), async |connection| {
                    connection.fetch_flags(&set, None).await
                })
                .await?
            }
            None => Vec::new(),
        };
        let updates: Vec<_> = flag_updates
            .iter()
            .map(|update| (update.uid, update.flags))
            .collect();
        let local_changes_pending = self.store.has_pending_operations(&self.account.id)?;
        let mut changed = !removed.is_empty();
        if !local_changes_pending {
            changed |= self.store.update_flags(mailbox.id, &updates)?;
            match self
                .confirm_moved_in(mailbox, &local_uids, &server_uids)
                .await
            {
                Err(Error::Server(_)) => {}
                confirmed => {
                    changed |= confirmed?;
                    changed |= self.store.clear_unconfirmed_links(mailbox.id)?;
                }
            }
        }
        self.store.save_mailbox_sync_state(
            mailbox.id,
            &MailboxSyncState {
                uidvalidity: selected.uid_validity,
                uidnext: status.uid_next.max(selected.uid_next),
                highest_modseq: if local_changes_pending {
                    state.highest_modseq.filter(|_| same_validity)
                } else {
                    selected.highest_modseq.or(status.highest_modseq)
                },
                sync_since: Some(window_start),
                synced_at: (!local_changes_pending).then(now_millis),
            },
        )?;
        if changed {
            self.events.mailboxes_changed([mailbox.id]);
        }
        Ok(true)
    }

    async fn confirm_moved_in(
        &mut self,
        mailbox: &Mailbox,
        local_uids: &HashSet<u32>,
        server_uids: &HashSet<u32>,
    ) -> Result<bool> {
        let message_ids = self.store.unconfirmed_message_ids(mailbox.id)?;
        let mut found = HashSet::new();
        for batch in message_ids.chunks(MESSAGE_ID_SEARCH_BATCH_SIZE) {
            found.extend(
                self.with_imap(Some(&mailbox.remote_name), async |connection| {
                    connection.search_message_ids(batch).await
                })
                .await?,
            );
        }
        let moved_in: Vec<u32> = found
            .into_iter()
            .filter(|uid| !local_uids.contains(uid) && !server_uids.contains(uid))
            .collect();
        let mut confirmed = false;
        for batch in moved_in.chunks(FETCH_BATCH_SIZE) {
            let summaries = self
                .with_imap(Some(&mailbox.remote_name), async |connection| {
                    connection.fetch_summaries(batch).await
                })
                .await?;
            let messages: Vec<FetchedMessage> = summaries
                .into_iter()
                .filter(|summary| !summary.flags.deleted)
                .map(fetched_message)
                .collect();
            self.store
                .insert_messages(&self.account.id, mailbox.id, &messages)?;
            confirmed |= !messages.is_empty();
        }
        Ok(confirmed)
    }

    async fn fetch_raw(&mut self, email_id: i64) -> Result<Vec<u8>> {
        let (remote_name, uid) = self.store.fetch_location(email_id)?;
        self.with_imap(Some(&remote_name), async |connection| {
            connection.fetch_raw(uid).await
        })
        .await
    }

    async fn fetch_body(&mut self, email_id: i64) -> Result<RenderedBody> {
        if let Some(body) = self.store.body(email_id)? {
            return Ok(body);
        }
        let body = mail_mime::render(&self.fetch_raw(email_id).await?)?;
        self.store.save_body(email_id, &body)?;
        Ok(body)
    }

    async fn save_attachment(
        &mut self,
        email_id: i64,
        index: u32,
        directory: PathBuf,
    ) -> Result<String> {
        let folder = directory.join(format!("{email_id}-{index}"));
        let known = self.store.body(email_id).ok().flatten().and_then(|body| {
            body.attachments
                .into_iter()
                .find(|item| item.index == index)
        });
        if let Some(item) = known {
            let cached = folder.join(crate::safe_file_name(&item.filename));
            if is_fresh(&cached, item.size) {
                return Ok(cached.to_string_lossy().into_owned());
            }
        }
        let raw = self.fetch_raw(email_id).await?;
        let (filename, bytes) = mail_mime::attachment(&raw, index).ok_or(Error::NotFound)?;
        let safe_name = crate::safe_file_name(&filename);
        let target = folder.join(safe_name);
        let parent = target.parent().ok_or(Error::NotFound)?;
        std::fs::create_dir_all(parent).map_err(|error| Error::Storage(error.to_string()))?;
        let partial = folder.join(format!(".{}.tmp", uuid::Uuid::new_v4().simple()));
        std::fs::write(&partial, bytes)
            .and_then(|()| std::fs::rename(&partial, &target))
            .map_err(|error| {
                let _ = std::fs::remove_file(&partial);
                Error::Storage(error.to_string())
            })?;
        Ok(target.to_string_lossy().into_owned())
    }

    async fn save_source(&mut self, email_id: i64, directory: PathBuf) -> Result<String> {
        let raw = self.fetch_raw(email_id).await?;
        let subject = self
            .store
            .reply_context(email_id)?
            .subject
            .unwrap_or_default();
        let name: String = subject.trim().chars().take(60).collect();
        let filename = if name.is_empty() {
            "message".to_owned()
        } else {
            name
        };
        let target = directory
            .join(format!("{email_id}-source"))
            .join(crate::safe_file_name(&format!("{filename}.txt")));
        let parent = target.parent().ok_or(Error::NotFound)?;
        std::fs::create_dir_all(parent).map_err(|error| Error::Storage(error.to_string()))?;
        std::fs::write(&target, raw).map_err(|error| Error::Storage(error.to_string()))?;
        Ok(target.to_string_lossy().into_owned())
    }

    fn holds_back(&self, kind: &str, now: i64) -> bool {
        let server = server_for_operation(kind);
        self.blocked_servers.contains(server)
            || (server == ServerKind::Imap && now < self.operations_paused_until)
    }

    pub async fn drain_operations(&mut self) -> Result<Vec<i64>> {
        if !self.has_secret() {
            return Ok(Vec::new());
        }
        let mut changed_mailboxes = HashSet::new();
        let mut drafts_saved = false;
        let mut completed = false;
        for pending in self.store.due_operations(&self.account.id, now_millis())? {
            if self.holds_back(&pending.kind, now_millis()) {
                continue;
            }
            let Some(payload) = self.store.begin_operation(pending.id)? else {
                continue;
            };
            let Ok(operation) = serde_json::from_str::<Operation>(&payload) else {
                self.store
                    .fail_operation(pending.id, "unreadable operation")?;
                continue;
            };
            let reused = self.connection.is_some();
            let mut result = self.execute(&operation, &mut changed_mailboxes).await;
            if reused && self.connection.is_none() && matches!(result, Err(Error::Network(_))) {
                result = self.execute(&operation, &mut changed_mailboxes).await;
            }
            match result {
                Ok(()) => {
                    drafts_saved |= matches!(operation, Operation::AppendDraft { .. });
                    self.store.complete_operation(pending.id)?;
                    completed = true;
                }
                Err(error @ (Error::Network(_) | Error::Auth)) => {
                    let attempts = pending.attempts + 1;
                    operations::postpone(
                        &self.store,
                        &self.account.id,
                        pending.id,
                        &operation,
                        attempts,
                        now_millis() + operations::backoff_ms(attempts),
                        &error.to_string(),
                    )?;
                    return Err(error);
                }
                Err(error @ Error::UntrustedCertificate(_)) => {
                    operations::postpone(
                        &self.store,
                        &self.account.id,
                        pending.id,
                        &operation,
                        pending.attempts,
                        now_millis(),
                        &error.to_string(),
                    )?;
                    self.report(error);
                }
                Err(error) => {
                    let attempts = pending.attempts + 1;
                    if gives_up(&operation, &error, attempts) {
                        self.store.fail_operation(pending.id, &error.to_string())?;
                        self.events.emit(CoreEvent::OpFailed {
                            account_id: self.account.id.clone(),
                            message: error.to_string(),
                        });
                    } else {
                        let retry_at = now_millis() + operations::backoff_ms(attempts);
                        operations::postpone(
                            &self.store,
                            &self.account.id,
                            pending.id,
                            &operation,
                            attempts,
                            retry_at,
                            &error.to_string(),
                        )?;
                        if matches!(error, Error::Server(_)) {
                            self.operations_paused_until = retry_at;
                        }
                    }
                }
            }
        }
        if completed && self.failed {
            self.report_success();
        }
        if !changed_mailboxes.is_empty() {
            for mailbox_id in &changed_mailboxes {
                if let Ok(mut state) = self.store.mailbox_sync_state(*mailbox_id) {
                    state.synced_at = None;
                    self.store.save_mailbox_sync_state(*mailbox_id, &state)?;
                }
            }
        }
        if !drafts_saved {
            return Ok(Vec::new());
        }
        Ok(self
            .store
            .mailbox_by_role(&self.account.id, MailboxRole::Drafts)?
            .map(|drafts| drafts.id)
            .into_iter()
            .collect())
    }

    async fn locate_on_server(&mut self, sources: &[Source]) -> Result<Vec<Source>> {
        let mut located = Vec::with_capacity(sources.len());
        let mut claimed: HashSet<(i64, u32)> = sources
            .iter()
            .filter_map(|source| source.uid.map(|uid| (source.mailbox_id, uid)))
            .collect();
        for source in sources {
            if source.uid.is_some() {
                located.push(*source);
                continue;
            }
            let Some(message_id) = self.store.email_message_id(source.email_id)? else {
                continue;
            };
            let remote_name = self.store.mailbox(source.mailbox_id)?.remote_name;
            let uids = self
                .with_imap(Some(&remote_name), async |connection| {
                    connection.search_message_id(&message_id).await
                })
                .await?;
            if let Some(uid) = newest_unclaimed(source.mailbox_id, uids, &mut claimed) {
                located.push(Source {
                    uid: Some(uid),
                    ..*source
                });
            }
        }
        Ok(located)
    }

    async fn execute(
        &mut self,
        operation: &Operation,
        changed_mailboxes: &mut HashSet<i64>,
    ) -> Result<()> {
        match operation {
            Operation::SetKeywords {
                email_ids,
                add,
                remove,
            } => {
                let locations = self.store.locations(email_ids)?;
                let sources: Vec<Source> = locations.into_iter().map(Source::from).collect();
                for (mailbox_id, uids) in group_by_mailbox(&sources) {
                    let remote_name = self.store.mailbox(mailbox_id)?.remote_name;
                    let added: Vec<&str> = add.iter().map(|keyword| keyword.imap_flag()).collect();
                    let removed: Vec<&str> =
                        remove.iter().map(|keyword| keyword.imap_flag()).collect();
                    self.with_imap(Some(&remote_name), async |connection| {
                        if !added.is_empty() {
                            connection.store_flags(&uids, true, &added).await?;
                        }
                        if !removed.is_empty() {
                            connection.store_flags(&uids, false, &removed).await?;
                        }
                        Ok(())
                    })
                    .await?;
                    changed_mailboxes.insert(mailbox_id);
                }
                Ok(())
            }
            Operation::Move {
                sources,
                target_mailbox_id,
            } => {
                let target = self.store.mailbox(*target_mailbox_id)?.remote_name;
                let sources = self.locate_on_server(sources).await?;
                for (mailbox_id, uids) in group_by_mailbox(&sources) {
                    let remote_name = self.store.mailbox(mailbox_id)?.remote_name;
                    self.with_imap(Some(&remote_name), async |connection| {
                        connection.move_messages(&uids, &target).await
                    })
                    .await?;
                    changed_mailboxes.insert(mailbox_id);
                }
                changed_mailboxes.insert(*target_mailbox_id);
                Ok(())
            }
            Operation::Delete { sources } => {
                let sources = self.locate_on_server(sources).await?;
                for (mailbox_id, uids) in group_by_mailbox(&sources) {
                    let remote_name = self.store.mailbox(mailbox_id)?.remote_name;
                    self.with_imap(Some(&remote_name), async |connection| {
                        connection.delete_messages(&uids).await
                    })
                    .await?;
                    changed_mailboxes.insert(mailbox_id);
                }
                Ok(())
            }
            Operation::Send {
                raw,
                envelope_from,
                recipients,
            } => {
                let credential = self.smtp_credential().await?;
                let sent = proto_smtp::send(
                    &self.account.smtp,
                    self.account.outgoing_username(),
                    &credential,
                    envelope_from,
                    recipients,
                    raw.as_bytes(),
                )
                .await
                .map_err(|error| {
                    untrusted_as_network_for_oauth(self.account.authentication, error)
                });
                let filed_by_server = match sent {
                    Ok(()) => self.account.is_gmail(),
                    Err(error) if sends_through_graph(self.account.authentication, &error) => {
                        let token = credentials::graph_token(
                            &self.account,
                            &self.secret,
                            &self.tokens,
                            &self.events,
                        )
                        .await?;
                        mail_auth::graph::send_mail(
                            &token,
                            &mail_mime::with_bcc_header(raw.as_bytes(), recipients),
                        )
                        .await?;
                        true
                    }
                    Err(error) => return Err(error),
                };
                if !filed_by_server {
                    operations::enqueue(
                        &self.store,
                        &self.account.id,
                        &Operation::AppendSent { raw: raw.clone() },
                    )?;
                }
                Ok(())
            }
            Operation::AppendSent { raw } => {
                let Some(sent) = self
                    .store
                    .mailbox_by_role(&self.account.id, MailboxRole::Sent)?
                else {
                    return Ok(());
                };
                self.with_imap(None, async |connection| {
                    connection.append(&sent.remote_name, raw.as_bytes()).await
                })
                .await?;
                changed_mailboxes.insert(sent.id);
                Ok(())
            }
            Operation::AppendDraft { raw } => {
                let Some(drafts) = self
                    .store
                    .mailbox_by_role(&self.account.id, MailboxRole::Drafts)?
                else {
                    return Ok(());
                };
                self.with_imap(None, async |connection| {
                    connection
                        .append_draft(&drafts.remote_name, raw.as_bytes())
                        .await
                })
                .await?;
                changed_mailboxes.insert(drafts.id);
                Ok(())
            }
        }
    }
}

fn fetched_message(summary: proto_imap::FetchedSummary) -> FetchedMessage {
    let mut headers = mail_mime::parse_summary(&summary.header, &summary.text);
    if let Some(preview) = &summary.preview {
        headers.preview = mail_mime::server_preview(preview);
    }
    FetchedMessage {
        uid: summary.uid,
        flags: summary.flags,
        internal_date: summary.internal_date,
        size: summary.size,
        headers,
    }
}

fn idle_disconnect_delay(used_at: i64, now: i64) -> Duration {
    let unused_for = Duration::from_millis(now.saturating_sub(used_at).max(0) as u64);
    CONNECTION_IDLE_TIMEOUT.saturating_sub(unused_for)
}

fn failed_status(kind: SyncErrorKind, message: String) -> SyncStatus {
    SyncStatus::Failed {
        kind,
        message,
        certificate: None,
    }
}

fn breaks_connection(error: &Error) -> bool {
    matches!(error, Error::Network(_) | Error::Auth | Error::Server(_))
}

fn gives_up(operation: &Operation, error: &Error, attempts: u32) -> bool {
    attempts >= MAX_ATTEMPTS
        || match error {
            Error::Server(_) => {
                attempts >= MAX_REFUSALS || !matches!(operation, Operation::SetKeywords { .. })
            }
            Error::InvalidInput(_) | Error::NotFound => true,
            _ => false,
        }
}

fn retry_on_new_connection<T>(result: &Result<T>) -> bool {
    matches!(result, Err(Error::NotFound | Error::Network(_)))
}

fn newest_unclaimed(
    mailbox_id: i64,
    found: Vec<u32>,
    claimed: &mut HashSet<(i64, u32)>,
) -> Option<u32> {
    let uid = found
        .into_iter()
        .filter(|uid| !claimed.contains(&(mailbox_id, *uid)))
        .max()?;
    claimed.insert((mailbox_id, uid));
    Some(uid)
}

fn group_by_mailbox(sources: &[Source]) -> BTreeMap<i64, Vec<u32>> {
    let mut groups: BTreeMap<i64, Vec<u32>> = BTreeMap::new();
    for source in sources {
        if let Some(uid) = source.uid {
            groups.entry(source.mailbox_id).or_default().push(uid);
        }
    }
    groups
}

fn is_fresh(path: &std::path::Path, size: u64) -> bool {
    std::fs::metadata(path)
        .ok()
        .filter(|meta| meta.is_file() && size > 0 && meta.len() == size)
        .and_then(|meta| meta.modified().ok())
        .and_then(|modified| modified.elapsed().ok())
        .is_some_and(|age| age < ATTACHMENT_CACHE_TTL)
}

fn sends_through_graph(authentication: Authentication, error: &Error) -> bool {
    authentication == Authentication::Microsoft
        && matches!(error, Error::Server(message) if message.contains("5.7.139"))
}

#[cfg(test)]
#[path = "../../../tests/mail_sync/worker.rs"]
mod tests;
