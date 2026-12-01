mod credentials;
mod events;
mod operations;
mod worker;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, RwLock};
use std::time::Duration;

use mail_mime::{AttachmentContent, OutgoingMessage};
use mail_model::{
    Account, AccountConfig, Address, Authentication, Category, CoreEvent, Credential, Draft,
    EmailSummary, Error, Keyword, MAX_ATTACHMENTS_BYTES, Mailbox, MailboxRole, NewMessage,
    OutgoingAttachment, PreparedMessage, Protection, RenderedBody, Result, SearchHit, ServerConfig,
    SignedPartFiles, ThreadFilter, ThreadPage, ThreadScope, UnsubscribeOutcome, now_millis,
};
use mail_store::Store;
use tokio::runtime::Handle;
use tokio::sync::{mpsc, oneshot};
use tokio::task::JoinHandle;

use credentials::TokenCache;
pub use events::EventSink;
use events::Events;
pub use mail_auth::oauth::SignInRequest;
use mail_auth::oauth::{self, Grant, Identity, PendingSignIn};
use operations::Operation;
use worker::{Command, Heartbeat, Secret, Worker};

const PERIODIC_SYNC_INTERVAL: Duration = Duration::from_secs(3 * 60);
const IDLE_RENEWAL: Duration = Duration::from_secs(25 * 60);
const IDLE_RECONNECT_DELAY: Duration = Duration::from_secs(30);
const UNSUBSCRIBE_TIMEOUT: Duration = Duration::from_secs(15);
const STALLED_WORKER_TIMEOUT_MS: i64 = 20 * 60 * 1000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Destination {
    Mailbox(i64),
    Inbox,
    Archive,
    Junk,
    Trash,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Relocation {
    pub email_ids: Vec<i64>,
    pub target_mailbox_id: Option<i64>,
}

struct Built {
    raw: String,
    envelope_from: String,
    recipients: Vec<String>,
}

struct AccountHandle {
    account: Account,
    secret: Secret,
    smtp_secret: Secret,
    tokens: TokenCache,
    commands: mpsc::UnboundedSender<Command>,
    worker: JoinHandle<()>,
    heartbeat: Heartbeat,
    idle: Option<JoinHandle<()>>,
}

impl AccountHandle {
    fn stalled(&self, before: i64) -> bool {
        let busy_since = self.heartbeat.load(Ordering::SeqCst);
        self.worker.is_finished() || (busy_since != 0 && busy_since <= before)
    }
}

pub struct Engine {
    store: Arc<Store>,
    runtime: Handle,
    events: Events,
    accounts: Mutex<HashMap<String, AccountHandle>>,
    foreground: AtomicBool,
    backgrounded_at: AtomicI64,
    ticker: Mutex<Option<JoinHandle<()>>>,
    pending_sign_in: Mutex<Option<PendingAccount>>,
}

struct PendingAccount {
    sign_in: PendingSignIn,
    email: Option<String>,
    servers: Option<ServerConfig>,
}

impl Engine {
    pub fn open(data_directory: &Path, runtime: Handle) -> Result<Arc<Engine>> {
        std::fs::create_dir_all(data_directory)
            .map_err(|error| Error::Storage(error.to_string()))?;
        let store = Arc::new(Store::open(&data_directory.join("mail.db"))?);
        store.reset_in_flight_operations(None)?;
        let indexer = store.clone();
        runtime.spawn_blocking(move || {
            while indexer.index_text_without_spaces().unwrap_or(false) {
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
        });
        let engine = Arc::new(Engine {
            store,
            runtime,
            events: Events::start(),
            accounts: Mutex::default(),
            foreground: AtomicBool::new(false),
            backgrounded_at: AtomicI64::new(0),
            ticker: Mutex::default(),
            pending_sign_in: Mutex::default(),
        });
        for account in engine.store.list_accounts()? {
            engine.start_worker(account, None, None);
        }
        Ok(engine)
    }

    pub fn set_event_sink(&self, sink: EventSink) {
        self.events.set_sink(sink);
    }

    fn accounts(&self) -> MutexGuard<'_, HashMap<String, AccountHandle>> {
        self.accounts
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn start_worker(&self, account: Account, secret: Option<String>, token: Option<(String, i64)>) {
        let handle = self.spawn_worker(
            account,
            Arc::new(RwLock::new(secret)),
            Arc::new(RwLock::new(None)),
            Arc::new(tokio::sync::Mutex::new(token)),
            None,
        );
        self.accounts().insert(handle.account.id.clone(), handle);
    }

    fn spawn_worker(
        &self,
        account: Account,
        secret: Secret,
        smtp_secret: Secret,
        tokens: TokenCache,
        idle: Option<JoinHandle<()>>,
    ) -> AccountHandle {
        let (commands, receiver) = mpsc::unbounded_channel();
        let worker = Worker::new(
            account.clone(),
            secret.clone(),
            smtp_secret.clone(),
            tokens.clone(),
            self.store.clone(),
            self.events.clone(),
            receiver,
        );
        let heartbeat = worker.heartbeat.clone();
        AccountHandle {
            worker: self.runtime.spawn(worker.run()),
            account,
            secret,
            smtp_secret,
            tokens,
            commands,
            heartbeat,
            idle,
        }
    }

    fn restart_stalled_workers(&self, before: i64) {
        for handle in self.accounts().values_mut() {
            if !handle.stalled(before) {
                continue;
            }
            handle.worker.abort();
            let _ = self
                .store
                .reset_in_flight_operations(Some(&handle.account.id));
            *handle = self.spawn_worker(
                handle.account.clone(),
                handle.secret.clone(),
                handle.smtp_secret.clone(),
                handle.tokens.clone(),
                handle.idle.take(),
            );
            let _ = handle.commands.send(Command::Sync {
                mailbox_ids: None,
                force: false,
            });
        }
    }

    fn dispatch(&self, account_id: &str, command: Command) {
        if let Some(handle) = self.accounts().get(account_id) {
            let _ = handle.commands.send(command);
        }
    }

    async fn request<T>(
        &self,
        account_id: &str,
        command: impl FnOnce(oneshot::Sender<Result<T>>) -> Command,
    ) -> Result<T> {
        let (reply, response) = oneshot::channel();
        self.dispatch(account_id, command(reply));
        response.await.map_err(|_| Error::NotFound)?
    }

    pub async fn discover(&self, email: &str) -> Result<ServerConfig> {
        mail_auth::discover(email).await
    }

    pub async fn add_account(
        &self,
        config: AccountConfig,
        secret: String,
        smtp_secret: Option<String>,
    ) -> Result<Account> {
        self.ensure_new(&config.email)?;
        let credential = Credential::Password(secret.clone());
        let connection = proto_imap::connect(&config.imap, &config.username, &credential).await?;
        connection.logout().await;
        proto_smtp::verify(
            &config.smtp,
            config.smtp_username.as_deref().unwrap_or(&config.username),
            &Credential::Password(smtp_secret.clone().unwrap_or_else(|| secret.clone())),
        )
        .await?;
        let account = Account {
            id: uuid::Uuid::new_v4().to_string(),
            email: config.email.trim().to_owned(),
            display_name: config.display_name.trim().to_owned(),
            username: config.username,
            smtp_username: config.smtp_username,
            imap: config.imap,
            smtp: config.smtp,
            color: self.store.next_account_color()?,
            created_at: now_millis(),
            authentication: Authentication::Password,
            oauth_server: None,
        };
        self.register(&account, secret, None)?;
        if let Some(smtp_secret) = smtp_secret {
            self.unlock_smtp(&account.id, smtp_secret);
        }
        Ok(account)
    }

    fn ensure_new(&self, email: &str) -> Result<()> {
        if self.store.has_account_for(email)? {
            return Err(Error::AccountExists);
        }
        Ok(())
    }

    fn register(
        &self,
        account: &Account,
        secret: String,
        token: Option<(String, i64)>,
    ) -> Result<()> {
        self.store.insert_account(account)?;
        self.store.set_notified_until(&account.id, now_millis())?;
        self.start_worker(account.clone(), Some(secret), token);
        if self.foreground.load(Ordering::SeqCst) {
            self.start_idle(&account.id);
        }
        self.dispatch(
            &account.id,
            Command::Sync {
                mailbox_ids: None,
                force: true,
            },
        );
        self.events.emit(CoreEvent::AccountsChanged);
        Ok(())
    }

    pub fn begin_sign_in(
        &self,
        provider: Authentication,
        login_hint: Option<String>,
    ) -> Result<SignInRequest> {
        let (request, sign_in) = oauth::begin(provider, login_hint.as_deref())?;
        self.remember(PendingAccount {
            sign_in,
            email: None,
            servers: None,
        });
        Ok(request)
    }

    fn remember(&self, pending: PendingAccount) {
        *self
            .pending_sign_in
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(pending);
    }

    pub async fn probe_oauth(
        &self,
        email: &str,
        imap: &mail_model::ServerEndpoint,
    ) -> Result<Option<String>> {
        let Some(configuration) = proto_imap::oauth_configuration(imap, email).await? else {
            return Ok(None);
        };
        Ok(mail_auth::server::discover(&configuration)
            .await
            .ok()
            .map(|metadata| metadata.issuer))
    }

    pub async fn begin_server_sign_in(
        &self,
        email: &str,
        servers: ServerConfig,
    ) -> Result<SignInRequest> {
        let email = email.trim();
        self.ensure_new(email)?;
        let configuration = proto_imap::oauth_configuration(&servers.imap, email)
            .await?
            .ok_or_else(|| Error::Server("this server does not offer OAuth sign-in".into()))?;
        let metadata = mail_auth::server::discover(&configuration).await?;
        let server = mail_auth::server::register(&metadata).await?;
        self.begin_at_server(&server, email, servers)
    }

    fn begin_at_server(
        &self,
        server: &mail_model::OAuthServer,
        email: &str,
        servers: ServerConfig,
    ) -> Result<SignInRequest> {
        let resources = mail_auth::server::served_resources(
            &server.issuer,
            &[servers.imap.host.as_str(), servers.smtp.host.as_str()],
        );
        let resources: Vec<&str> = resources.iter().map(String::as_str).collect();
        let (request, sign_in) = oauth::begin_server(server, email, &resources)?;
        self.remember(PendingAccount {
            sign_in,
            email: Some(email.to_owned()),
            servers: Some(servers),
        });
        Ok(request)
    }

    pub fn begin_account_sign_in(&self, account_id: &str) -> Result<SignInRequest> {
        let account = self.store.account(account_id)?;
        match (account.authentication, &account.oauth_server) {
            (Authentication::Password, _) => Err(Error::InvalidInput(
                "this account signs in with a password".into(),
            )),
            (Authentication::Server, Some(server)) => self.begin_at_server(
                server,
                &account.email,
                ServerConfig {
                    imap: account.imap.clone(),
                    smtp: account.smtp.clone(),
                    username: account.username.clone(),
                    smtp_username: None,
                },
            ),
            (Authentication::Server, None) => Err(Error::InvalidInput(
                "no OAuth server for this account".into(),
            )),
            (provider, _) => self.begin_sign_in(provider, Some(account.email)),
        }
    }

    async fn finish_sign_in(
        &self,
        callback_url: &str,
    ) -> Result<(PendingAccount, Grant, Identity, String)> {
        let pending = self
            .pending_sign_in
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .take()
            .ok_or_else(|| Error::InvalidInput("no sign-in in progress".into()))?;
        let code = oauth::authorization_code(callback_url, &pending.sign_in)?;
        let grant = oauth::exchange(&pending.sign_in, &code).await?;
        let identity = grant
            .identity
            .clone()
            .or_else(|| {
                pending.email.clone().map(|email| Identity {
                    email,
                    name: None,
                    tenant: None,
                })
            })
            .ok_or_else(|| Error::Server("the provider did not give the address".into()))?;
        let refresh_token = grant
            .refresh_token
            .clone()
            .ok_or_else(|| Error::Server("the provider did not allow offline access".into()))?;
        Ok((pending, grant, identity, refresh_token))
    }

    pub async fn add_oauth_account(
        &self,
        callback_url: &str,
        display_name: &str,
    ) -> Result<Account> {
        let (pending, grant, identity, refresh_token) = self.finish_sign_in(callback_url).await?;
        let authentication = pending.sign_in.provider;
        self.ensure_new(&identity.email)?;
        let config = match pending.servers {
            Some(mut servers) => {
                if servers.username.trim().is_empty() {
                    servers.username = identity.email.clone();
                }
                servers
            }
            None => oauth::servers(authentication, &identity),
        };
        let credential = credentials::token_credential(authentication, grant.access_token.clone());
        let connection = proto_imap::connect(&config.imap, &config.username, &credential)
            .await
            .map_err(|error| refused_sign_in(error, &config.imap.host, &identity.email))?;
        connection.logout().await;
        match proto_smtp::verify(&config.smtp, &config.username, &credential).await {
            Ok(()) | Err(Error::Server(_)) => {}
            Err(error) => {
                return Err(refused_sign_in(error, &config.smtp.host, &identity.email));
            }
        }
        let display_name = [display_name, identity.name.as_deref().unwrap_or_default()]
            .into_iter()
            .map(str::trim)
            .find(|name| !name.is_empty())
            .unwrap_or(&identity.email)
            .to_owned();
        let account = Account {
            id: uuid::Uuid::new_v4().to_string(),
            email: identity.email.clone(),
            display_name,
            username: config.username,
            smtp_username: None,
            imap: config.imap,
            smtp: config.smtp,
            color: self.store.next_account_color()?,
            created_at: now_millis(),
            authentication,
            oauth_server: pending.sign_in.server,
        };
        self.register(
            &account,
            refresh_token.clone(),
            Some((grant.access_token, grant.expires_at)),
        )?;
        self.events.emit(CoreEvent::SecretChanged {
            account_id: account.id.clone(),
            secret: refresh_token,
        });
        Ok(account)
    }

    pub async fn reauthorize(&self, account_id: &str, callback_url: &str) -> Result<()> {
        let account = self.store.account(account_id)?;
        let (pending, grant, identity, refresh_token) = self.finish_sign_in(callback_url).await?;
        let authentication = pending.sign_in.provider;
        if authentication != account.authentication
            || !identity.email.eq_ignore_ascii_case(&account.email)
        {
            return Err(Error::InvalidInput(format!(
                "signed in as {}",
                identity.email
            )));
        }
        let connection = proto_imap::connect(
            &account.imap,
            &account.username,
            &credentials::token_credential(authentication, grant.access_token.clone()),
        )
        .await
        .map_err(|error| refused_sign_in(error, &account.imap.host, &identity.email))?;
        connection.logout().await;
        let tokens = self
            .accounts()
            .get(account_id)
            .map(|handle| handle.tokens.clone());
        if let Some(tokens) = tokens {
            *tokens.lock().await = Some((grant.access_token, grant.expires_at));
        }
        self.unlock_account(account_id, refresh_token.clone());
        self.events.emit(CoreEvent::SecretChanged {
            account_id: account_id.to_owned(),
            secret: refresh_token,
        });
        self.dispatch(
            account_id,
            Command::Sync {
                mailbox_ids: None,
                force: true,
            },
        );
        Ok(())
    }

    pub fn unlock_account(&self, account_id: &str, secret: String) {
        let unlocked = match self.accounts().get(account_id) {
            Some(handle) => {
                *handle
                    .secret
                    .write()
                    .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(secret);
                true
            }
            None => false,
        };
        if unlocked && self.foreground.load(Ordering::SeqCst) {
            self.start_idle(account_id);
            self.dispatch(
                account_id,
                Command::Sync {
                    mailbox_ids: None,
                    force: false,
                },
            );
        }
    }

    pub fn unlock_smtp(&self, account_id: &str, secret: String) {
        if let Some(handle) = self.accounts().get(account_id) {
            *handle
                .smtp_secret
                .write()
                .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(secret);
        }
    }

    pub async fn update_servers(
        &self,
        account_id: &str,
        servers: ServerConfig,
        secret: Option<String>,
        smtp_secret: Option<String>,
    ) -> Result<()> {
        let account = self.store.account(account_id)?;
        if account.authentication != Authentication::Password {
            return Err(Error::InvalidInput(
                "only password accounts have server settings".into(),
            ));
        }
        let (held_secret, held_smtp_secret) = self
            .accounts()
            .get(account_id)
            .map(|handle| (handle.secret.clone(), handle.smtp_secret.clone()))
            .ok_or(Error::NotFound)?;
        let read = |held: &Secret| {
            held.read()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .clone()
        };
        let incoming = secret.or_else(|| read(&held_secret)).ok_or(Error::Auth)?;
        let outgoing = match servers.smtp_username {
            Some(_) => smtp_secret
                .clone()
                .or_else(|| read(&held_smtp_secret))
                .unwrap_or_else(|| incoming.clone()),
            None => incoming.clone(),
        };
        let connection = proto_imap::connect(
            &servers.imap,
            &servers.username,
            &Credential::Password(incoming.clone()),
        )
        .await?;
        connection.logout().await;
        proto_smtp::verify(
            &servers.smtp,
            servers
                .smtp_username
                .as_deref()
                .unwrap_or(&servers.username),
            &Credential::Password(outgoing),
        )
        .await?;
        self.store.update_servers(account_id, &servers)?;
        *held_secret
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(incoming);
        if servers.smtp_username.is_none() {
            *held_smtp_secret
                .write()
                .unwrap_or_else(|poisoned| poisoned.into_inner()) = None;
        } else if smtp_secret.is_some() {
            *held_smtp_secret
                .write()
                .unwrap_or_else(|poisoned| poisoned.into_inner()) = smtp_secret;
        }
        let account = self.store.account(account_id)?;
        if let Some(handle) = self.accounts().get_mut(account_id) {
            handle.worker.abort();
            if let Some(idle) = handle.idle.take() {
                idle.abort();
            }
            let _ = self.store.reset_in_flight_operations(Some(account_id));
            *handle = self.spawn_worker(
                account,
                handle.secret.clone(),
                handle.smtp_secret.clone(),
                handle.tokens.clone(),
                None,
            );
        }
        if self.foreground.load(Ordering::SeqCst) {
            self.start_idle(account_id);
        }
        self.dispatch(
            account_id,
            Command::Sync {
                mailbox_ids: None,
                force: true,
            },
        );
        self.events.emit(CoreEvent::AccountsChanged);
        Ok(())
    }

    pub fn list_accounts(&self) -> Result<Vec<Account>> {
        self.store.list_accounts()
    }

    pub fn rename_account(&self, account_id: &str, display_name: &str) -> Result<()> {
        self.store.rename_account(account_id, display_name.trim())?;
        self.events.emit(CoreEvent::AccountsChanged);
        Ok(())
    }

    pub fn set_account_color(&self, account_id: &str, color: u32) -> Result<()> {
        self.store.set_account_color(account_id, color)?;
        self.events.emit(CoreEvent::AccountsChanged);
        Ok(())
    }

    pub fn remove_account(&self, account_id: &str) -> Result<()> {
        if let Some(handle) = self.accounts().remove(account_id) {
            handle.worker.abort();
            if let Some(idle) = handle.idle {
                idle.abort();
            }
        }
        self.store.delete_account(account_id)?;
        self.events.emit(CoreEvent::AccountsChanged);
        Ok(())
    }

    pub fn list_mailboxes(&self, account_id: Option<&str>) -> Result<Vec<Mailbox>> {
        self.store.list_mailboxes(account_id)
    }

    pub fn list_threads(
        &self,
        scope: ThreadScope,
        filter: &ThreadFilter,
        category: Option<Category>,
        cursor: Option<&str>,
        limit: u32,
    ) -> Result<ThreadPage> {
        self.store
            .list_threads(scope, filter, category, cursor, limit)
    }

    pub fn set_sender_category(&self, sender: &str, category: Category) -> Result<()> {
        let mailbox_ids = self.store.set_sender_category(sender, category)?;
        self.events.mailboxes_changed(mailbox_ids);
        Ok(())
    }

    pub fn thread_emails(
        &self,
        thread_id: i64,
        context_mailbox_id: Option<i64>,
    ) -> Result<Vec<EmailSummary>> {
        self.store.thread_emails(thread_id, context_mailbox_id)
    }

    pub fn suggest_addresses(&self, query: &str, limit: u32) -> Result<Vec<Address>> {
        self.store.suggest_addresses(query, limit)
    }

    pub fn search(&self, query: &str, limit: u32, mailbox_ids: &[i64]) -> Result<Vec<SearchHit>> {
        self.store.search(query, limit, mailbox_ids)
    }

    pub async fn body(&self, email_id: i64) -> Result<RenderedBody> {
        if let Some(body) = self.store.body(email_id)? {
            return Ok(body);
        }
        let account_id = self.store.account_of_email(email_id)?;
        self.request(&account_id, |reply| Command::FetchBody { email_id, reply })
            .await
    }

    pub async fn save_signed_parts(
        &self,
        email_id: i64,
        directory: PathBuf,
    ) -> Result<SignedPartFiles> {
        // a kept message needs neither the network nor a turn of the account's worker
        if let Some(raw) = self.store.pgp_message(email_id)? {
            return worker::write_signed_parts(&raw, email_id, &directory);
        }
        let account_id = self.store.account_of_email(email_id)?;
        self.request(&account_id, |reply| Command::SaveSignedParts {
            email_id,
            directory,
            reply,
        })
        .await
    }

    pub async fn save_encrypted_part(&self, email_id: i64, directory: PathBuf) -> Result<String> {
        if let Some(raw) = self.store.pgp_message(email_id)? {
            return worker::write_encrypted_part(&raw, email_id, &directory);
        }
        let account_id = self.store.account_of_email(email_id)?;
        self.request(&account_id, |reply| Command::SaveEncryptedPart {
            email_id,
            directory,
            reply,
        })
        .await
    }

    pub async fn save_attachment(
        &self,
        email_id: i64,
        index: u32,
        directory: PathBuf,
    ) -> Result<String> {
        let account_id = self.store.account_of_email(email_id)?;
        self.request(&account_id, |reply| Command::SaveAttachment {
            email_id,
            index,
            directory,
            reply,
        })
        .await
    }

    pub fn set_keywords(
        &self,
        email_ids: &[i64],
        add: &[Keyword],
        remove: &[Keyword],
    ) -> Result<()> {
        let mut by_account: HashMap<String, Vec<i64>> = HashMap::new();
        for email_id in email_ids {
            by_account
                .entry(self.store.account_of_email(*email_id)?)
                .or_default()
                .push(*email_id);
        }
        for (account_id, ids) in by_account {
            let changed_mailboxes = self.store.set_keywords(&ids, add, remove)?;
            self.events.mailboxes_changed(changed_mailboxes);
            operations::enqueue_keywords(
                &self.store,
                &account_id,
                ids,
                add.to_vec(),
                remove.to_vec(),
            )?;
            self.dispatch(&account_id, Command::DrainOperations);
        }
        Ok(())
    }

    pub fn set_thread_keywords(
        &self,
        mailbox_id: i64,
        thread_id: i64,
        add: &[Keyword],
        remove: &[Keyword],
    ) -> Result<()> {
        self.set_keywords(
            &self.store.thread_email_ids(mailbox_id, thread_id)?,
            add,
            remove,
        )
    }

    pub fn move_thread(
        &self,
        mailbox_id: i64,
        thread_id: i64,
        destination: Destination,
        hold: Duration,
    ) -> Result<Relocation> {
        self.move_emails(
            &self.store.thread_email_ids(mailbox_id, thread_id)?,
            mailbox_id,
            destination,
            hold,
        )
    }

    pub fn move_emails(
        &self,
        email_ids: &[i64],
        from_mailbox_id: i64,
        destination: Destination,
        hold: Duration,
    ) -> Result<Relocation> {
        let from = self.store.mailbox(from_mailbox_id)?;
        let target = self.resolve(&from, destination)?;
        let relocation = Relocation {
            email_ids: email_ids.to_vec(),
            target_mailbox_id: target,
        };
        if email_ids.is_empty() || target == Some(from.id) {
            return Ok(relocation);
        }
        let sources = self.store.move_emails(email_ids, from.id, target)?;
        let not_before = now_millis() + hold.as_millis() as i64;
        operations::enqueue_relocation(&self.store, &from.account_id, sources, target, not_before)?;
        self.events
            .mailboxes_changed(std::iter::once(from.id).chain(target));
        self.dispatch(&from.account_id, Command::DrainOperations);
        Ok(relocation)
    }

    fn resolve(&self, from: &Mailbox, destination: Destination) -> Result<Option<i64>> {
        let by_role = |role| self.store.mailbox_by_role(&from.account_id, role);
        Ok(match destination {
            Destination::Mailbox(mailbox_id) => Some(mailbox_id),
            Destination::Inbox => Some(
                by_role(MailboxRole::Inbox)?
                    .ok_or_else(|| Error::InvalidInput("no inbox".into()))?
                    .id,
            ),
            Destination::Junk => Some(
                by_role(MailboxRole::Junk)?
                    .ok_or_else(|| Error::InvalidInput("no junk mailbox".into()))?
                    .id,
            ),
            Destination::Archive => Some(
                by_role(MailboxRole::Archive)?
                    .or(by_role(MailboxRole::All)?)
                    .ok_or_else(|| Error::InvalidInput("no archive mailbox".into()))?
                    .id,
            ),
            Destination::Trash if from.role == Some(MailboxRole::Trash) => None,
            Destination::Trash => by_role(MailboxRole::Trash)?.map(|trash| trash.id),
        })
    }

    pub fn send(&self, draft: Draft) -> Result<()> {
        self.queue_send(draft, true)
    }

    fn queue_send(&self, draft: Draft, remember_recipients: bool) -> Result<()> {
        if draft.to.is_empty() && draft.cc.is_empty() && draft.bcc.is_empty() {
            return Err(Error::InvalidInput("no recipient".into()));
        }
        let built = self.build(&draft, false)?;
        self.queue_built(draft, built, remember_recipients)
    }

    fn queue_built(&self, draft: Draft, built: Built, remember_recipients: bool) -> Result<()> {
        operations::enqueue(
            &self.store,
            &draft.account_id,
            &Operation::Send {
                raw: built.raw,
                envelope_from: built.envelope_from,
                recipients: built.recipients,
            },
        )?;
        if let Some(email_id) = draft.in_reply_to_email_id {
            self.set_keywords(&[email_id], &[Keyword::Answered], &[])?;
        }
        if let Some(email_id) = draft.draft_email_id {
            self.drop_draft(&draft.account_id, email_id)?;
        }
        let recipients: Vec<Address> = draft
            .to
            .iter()
            .chain(&draft.cc)
            .chain(&draft.bcc)
            .cloned()
            .collect();
        if remember_recipients {
            self.store.record_sent(&recipients, now_millis())?;
        }
        self.dispatch(&draft.account_id, Command::DrainOperations);
        Ok(())
    }

    pub fn save_draft(&self, draft: Draft) -> Result<()> {
        self.require_drafts(&draft.account_id)?;
        let built = self.build(&draft, true)?;
        self.queue_draft(draft, built.raw)
    }

    /// Builds a draft for an OpenPGP app to sign or encrypt. Nothing is queued or stored.
    pub fn prepare_protected(
        &self,
        draft: Draft,
        as_draft: bool,
        hide_subject: bool,
    ) -> Result<PreparedMessage> {
        let built = self.build_with(&draft, as_draft, mail_mime::build_canonical_message)?;
        let mut split = mail_mime::split_message(built.raw.as_bytes())?;
        if hide_subject {
            split = mail_mime::hide_subject(split);
        }
        Ok(PreparedMessage {
            headers: split.headers,
            content: split.content,
            envelope_from: built.envelope_from,
            recipients: built.recipients,
        })
    }

    /// Sends a prepared message, signed or encrypted. Does what `send` does, with these bytes.
    pub fn send_protected(
        &self,
        draft: Draft,
        prepared: PreparedMessage,
        protection: Protection,
    ) -> Result<()> {
        if draft.to.is_empty() && draft.cc.is_empty() && draft.bcc.is_empty() {
            return Err(Error::InvalidInput("no recipient".into()));
        }
        // the encrypted data would name the hidden recipients to the others
        if matches!(protection, Protection::Encrypted { .. }) && !draft.bcc.is_empty() {
            return Err(Error::InvalidInput("encrypted mail can't have Bcc".into()));
        }
        let built = Built {
            raw: protected_message(&prepared, protection)?,
            envelope_from: prepared.envelope_from,
            recipients: prepared.recipients,
        };
        self.queue_built(draft, built, true)
    }

    /// Saves an encrypted draft. Signed drafts don't exist: a draft is signed when sent.
    pub fn save_encrypted_draft(
        &self,
        draft: Draft,
        prepared: PreparedMessage,
        encrypted: Vec<u8>,
    ) -> Result<()> {
        self.require_drafts(&draft.account_id)?;
        let raw = protected_message(&prepared, Protection::Encrypted { encrypted })?;
        self.queue_draft(draft, raw)
    }

    fn require_drafts(&self, account_id: &str) -> Result<()> {
        if self
            .store
            .mailbox_by_role(account_id, MailboxRole::Drafts)?
            .is_none()
        {
            return Err(Error::InvalidInput("no drafts mailbox".into()));
        }
        Ok(())
    }

    fn queue_draft(&self, draft: Draft, raw: String) -> Result<()> {
        operations::enqueue(
            &self.store,
            &draft.account_id,
            &Operation::AppendDraft { raw },
        )?;
        if let Some(email_id) = draft.draft_email_id {
            self.drop_draft(&draft.account_id, email_id)?;
        }
        self.dispatch(&draft.account_id, Command::DrainOperations);
        Ok(())
    }

    fn drop_draft(&self, account_id: &str, email_id: i64) -> Result<()> {
        let Some(drafts) = self
            .store
            .mailbox_by_role(account_id, MailboxRole::Drafts)?
        else {
            return Ok(());
        };
        let sources = self.store.move_emails(&[email_id], drafts.id, None)?;
        operations::enqueue_relocation(&self.store, account_id, sources, None, 0)?;
        self.events.mailboxes_changed(std::iter::once(drafts.id));
        Ok(())
    }

    fn build(&self, draft: &Draft, as_draft: bool) -> Result<Built> {
        self.build_with(draft, as_draft, mail_mime::build_message)
    }

    fn build_with(
        &self,
        draft: &Draft,
        as_draft: bool,
        build_message: fn(OutgoingMessage) -> Result<mail_mime::BuiltMessage>,
    ) -> Result<Built> {
        let attachments = read_attachments(&draft.attachments)?;
        let account = self.store.account(&draft.account_id)?;
        let (in_reply_to, references) = match (draft.in_reply_to_email_id, draft.draft_email_id) {
            (Some(email_id), _) => {
                let context = self.store.reply_context(email_id)?;
                let mut references = context.references;
                references.extend(context.message_id.clone());
                (context.message_id, references)
            }
            (None, Some(email_id)) => {
                let references = self
                    .store
                    .reply_context(email_id)
                    .map(|context| context.references)
                    .unwrap_or_default();
                (references.last().cloned(), references)
            }
            (None, None) => (None, Vec::new()),
        };
        let from = draft.from.clone().unwrap_or_else(|| Address {
            name: Some(account.display_name.clone()),
            email: account.email.clone(),
        });
        let domain = from
            .email
            .rsplit_once('@')
            .map(|(_, domain)| domain)
            .unwrap_or("localhost");
        let message_id = format!("{}@{domain}", uuid::Uuid::new_v4());
        let built = build_message(OutgoingMessage {
            message_id: &message_id,
            from: &from,
            to: &draft.to,
            cc: &draft.cc,
            bcc: &draft.bcc,
            subject: &draft.subject,
            body_text: &draft.body_text,
            body_html: draft.body_html.as_deref(),
            in_reply_to: in_reply_to.as_deref(),
            references: &references,
            attachments,
            calendar: draft.calendar.as_deref(),
            draft: as_draft,
        })?;
        Ok(Built {
            raw: String::from_utf8(built.raw)
                .map_err(|_| Error::InvalidInput("message is not 7-bit safe".into()))?,
            envelope_from: built.envelope_from,
            recipients: built.recipients,
        })
    }

    pub fn unsubscribe(&self, email_id: i64) -> Result<UnsubscribeOutcome> {
        let not_a_list = || Error::InvalidInput("not from a mailing list".into());
        let unsubscribe = self
            .store
            .body(email_id)?
            .and_then(|body| body.unsubscribe)
            .ok_or_else(not_a_list)?;
        if let (true, Some(url)) = (unsubscribe.one_click, unsubscribe.https_url.as_deref())
            && post_one_click(url).is_ok()
        {
            return Ok(UnsubscribeOutcome::Done);
        }
        if let Some(mailto) = unsubscribe.mailto.as_deref() {
            self.queue_send(self.unsubscribe_draft(email_id, mailto)?, false)?;
            return Ok(UnsubscribeOutcome::Done);
        }
        unsubscribe
            .https_url
            .map(|url| UnsubscribeOutcome::OpenInBrowser { url })
            .ok_or_else(not_a_list)
    }

    fn unsubscribe_draft(&self, email_id: i64, mailto: &str) -> Result<Draft> {
        let url = url::Url::parse(mailto)
            .map_err(|_| Error::InvalidInput(format!("invalid unsubscribe address: {mailto}")))?;
        let email = percent_encoding::percent_decode_str(url.path())
            .decode_utf8_lossy()
            .into_owned();
        let parameter = |name: &str| {
            url.query_pairs()
                .find(|(key, _)| key.eq_ignore_ascii_case(name))
                .map(|(_, value)| value.into_owned())
        };
        Ok(Draft {
            account_id: self.store.account_of_email(email_id)?,
            to: vec![Address { name: None, email }],
            cc: vec![],
            bcc: vec![],
            subject: parameter("subject").unwrap_or_else(|| "unsubscribe".into()),
            body_text: parameter("body").unwrap_or_else(|| "unsubscribe".into()),
            body_html: None,
            in_reply_to_email_id: None,
            draft_email_id: None,
            attachments: vec![],
            from: None,
            calendar: None,
        })
    }

    pub fn sync_now(&self, account_id: Option<&str>) {
        let account_ids: Vec<String> = match account_id {
            Some(account_id) => vec![account_id.to_owned()],
            None => self.accounts().keys().cloned().collect(),
        };
        for account_id in account_ids {
            self.dispatch(
                &account_id,
                Command::Sync {
                    mailbox_ids: None,
                    force: true,
                },
            );
        }
    }

    pub fn open_mailbox(&self, mailbox_id: i64) -> Result<()> {
        let mailbox = self.store.mailbox(mailbox_id)?;
        self.dispatch(
            &mailbox.account_id,
            Command::Sync {
                mailbox_ids: Some(vec![mailbox_id]),
                force: false,
            },
        );
        Ok(())
    }

    pub fn load_older(&self, mailbox_id: i64) -> Result<()> {
        let mailbox = self.store.mailbox(mailbox_id)?;
        self.dispatch(&mailbox.account_id, Command::LoadOlder { mailbox_id });
        Ok(())
    }

    pub fn on_foreground(self: &Arc<Self>) {
        self.restart_stalled_workers(self.backgrounded_at.load(Ordering::SeqCst));
        if self.foreground.swap(true, Ordering::SeqCst) {
            return;
        }
        let account_ids: Vec<String> = self.accounts().keys().cloned().collect();
        for account_id in &account_ids {
            self.start_idle(account_id);
            self.dispatch(
                account_id,
                Command::Sync {
                    mailbox_ids: None,
                    force: false,
                },
            );
        }
        let engine = Arc::downgrade(self);
        let ticker = self.runtime.spawn(async move {
            loop {
                tokio::time::sleep(PERIODIC_SYNC_INTERVAL).await;
                let Some(engine) = engine.upgrade() else {
                    return;
                };
                engine.restart_stalled_workers(now_millis() - STALLED_WORKER_TIMEOUT_MS);
                let account_ids: Vec<String> = engine.accounts().keys().cloned().collect();
                for account_id in account_ids {
                    engine.dispatch(
                        &account_id,
                        Command::Sync {
                            mailbox_ids: None,
                            force: false,
                        },
                    );
                }
            }
        });
        if let Some(previous) = self
            .ticker
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .replace(ticker)
        {
            previous.abort();
        }
    }

    pub async fn check_new_mail(&self, budget: Duration) -> Result<Vec<NewMessage>> {
        let replies: Vec<oneshot::Receiver<()>> = self
            .accounts()
            .values()
            .filter_map(|handle| {
                let (reply, receiver) = oneshot::channel();
                handle
                    .commands
                    .send(Command::SyncInboxes { reply })
                    .ok()
                    .map(|_| receiver)
            })
            .collect();
        let _ = tokio::time::timeout(budget, async {
            for reply in replies {
                let _ = reply.await;
            }
        })
        .await;
        let mut found = Vec::new();
        for account in self.store.list_accounts()? {
            let after = self.store.notified_until(&account.id)?;
            found.extend(self.store.unread_inbox_emails_after(&account.id, after)?);
            self.store.advance_notified_until(&account.id)?;
        }
        found.sort_by_key(|message| message.email.received_at);
        Ok(found)
    }

    pub fn on_background(&self) {
        for account in self.store.list_accounts().unwrap_or_default() {
            let _ = self.store.advance_notified_until(&account.id);
        }
        self.backgrounded_at.store(now_millis(), Ordering::SeqCst);
        if !self.foreground.swap(false, Ordering::SeqCst) {
            return;
        }
        if let Some(ticker) = self
            .ticker
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .take()
        {
            ticker.abort();
        }
        for handle in self.accounts().values_mut() {
            if let Some(idle) = handle.idle.take() {
                idle.abort();
            }
            let _ = handle.commands.send(Command::Disconnect);
        }
    }

    fn start_idle(&self, account_id: &str) {
        let mut accounts = self.accounts();
        let Some(handle) = accounts.get_mut(account_id) else {
            return;
        };
        if handle.idle.as_ref().is_some_and(|idle| !idle.is_finished()) {
            return;
        }
        let account = handle.account.clone();
        let secret = handle.secret.clone();
        let tokens = handle.tokens.clone();
        let commands = handle.commands.clone();
        let store = self.store.clone();
        let events = self.events.clone();
        handle.idle = Some(self.runtime.spawn(watch_inbox(
            account, secret, tokens, events, store, commands,
        )));
    }
}

fn refused_sign_in(error: Error, host: &str, email: &str) -> Error {
    match error {
        Error::Auth => Error::Server(format!("{host} refused the sign-in of {email}")),
        other => other,
    }
}

async fn watch_inbox(
    account: Account,
    secret: Secret,
    tokens: TokenCache,
    events: Events,
    store: Arc<Store>,
    commands: mpsc::UnboundedSender<Command>,
) {
    loop {
        let inbox = store
            .mailbox_by_role(&account.id, MailboxRole::Inbox)
            .ok()
            .flatten();
        if let Some(inbox) = inbox
            && let Ok(credential) =
                credentials::credential(&account, &secret, &tokens, &events).await
            && let Ok(mut connection) =
                proto_imap::connect(&account.imap, &account.username, &credential).await
        {
            if !connection.capabilities.idle {
                connection.logout().await;
                return;
            }
            while let Ok((next, changed)) = connection
                .wait_for_changes(&inbox.remote_name, IDLE_RENEWAL)
                .await
            {
                connection = next;
                if changed {
                    let _ = commands.send(Command::Sync {
                        mailbox_ids: Some(vec![inbox.id]),
                        force: true,
                    });
                }
            }
        }
        tokio::time::sleep(IDLE_RECONNECT_DELAY).await;
    }
}

fn post_one_click(url: &str) -> Result<()> {
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_global(Some(UNSUBSCRIBE_TIMEOUT))
        .build()
        .into();
    agent
        .post(url)
        .send_form([("List-Unsubscribe", "One-Click")])
        .map(|_| ())
        .map_err(|error| Error::Network(error.to_string()))
}

fn read_attachments(attachments: &[OutgoingAttachment]) -> Result<Vec<AttachmentContent>> {
    let unreadable = |attachment: &OutgoingAttachment| {
        Error::InvalidInput(format!("cannot read attachment {}", attachment.filename))
    };
    let mut total = 0;
    for attachment in attachments {
        total += std::fs::metadata(&attachment.path)
            .map_err(|_| unreadable(attachment))?
            .len();
    }
    if total > MAX_ATTACHMENTS_BYTES {
        return Err(Error::InvalidInput(format!(
            "attachments exceed {MAX_ATTACHMENTS_BYTES} bytes"
        )));
    }
    attachments
        .iter()
        .map(|attachment| {
            Ok(AttachmentContent {
                filename: attachment.filename.clone(),
                mime_type: attachment.mime_type.clone(),
                bytes: std::fs::read(&attachment.path).map_err(|_| unreadable(attachment))?,
            })
        })
        .collect()
}

pub(crate) fn safe_file_name(filename: &str) -> String {
    filename
        .chars()
        .map(|character| {
            if matches!(character, '/' | '\\' | '\0') {
                '_'
            } else {
                character
            }
        })
        .collect()
}

pub fn save_attachment_from_file(path: &Path, index: u32, directory: &Path) -> Result<String> {
    let raw = std::fs::read(path).map_err(|error| Error::Storage(error.to_string()))?;
    let (filename, bytes) = mail_mime::attachment(&raw, index).ok_or(Error::NotFound)?;
    let stem = path
        .file_stem()
        .map(|stem| stem.to_string_lossy().into_owned())
        .unwrap_or_default();
    let target = directory
        .join(format!("{}-{index}", safe_file_name(&stem)))
        .join(safe_file_name(&filename));
    let parent = target.parent().ok_or(Error::NotFound)?;
    std::fs::create_dir_all(parent).map_err(|error| Error::Storage(error.to_string()))?;
    std::fs::write(&target, bytes).map_err(|error| Error::Storage(error.to_string()))?;
    Ok(target.to_string_lossy().into_owned())
}

fn protected_message(prepared: &PreparedMessage, protection: Protection) -> Result<String> {
    let split = mail_mime::Split {
        headers: prepared.headers.clone(),
        content: prepared.content.clone(),
    };
    // random, so it can't occur in the content
    let boundary = format!("pgp-{}", uuid::Uuid::new_v4().simple());
    let raw = match protection {
        Protection::Signed { signature, micalg } => {
            mail_mime::wrap_signed(&split, &signature, &micalg, &boundary)?
        }
        Protection::Encrypted { encrypted } => {
            mail_mime::wrap_encrypted(&split, &encrypted, &boundary)?
        }
    };
    String::from_utf8(raw).map_err(|_| Error::InvalidInput("message is not 7-bit safe".into()))
}

/// Renders what an OpenPGP app decrypted. Kept in memory: nothing here is stored.
pub fn render_decrypted(mime: &[u8]) -> Result<RenderedBody> {
    mail_mime::render(mime)
}

/// The subject which was encrypted along with a message, if there is one.
pub fn protected_subject(mime: &[u8]) -> Option<String> {
    mail_mime::protected_subject(mime)
}

/// Writes one attachment of a decrypted message, when the user opens it.
pub fn save_decrypted_attachment(mime: &[u8], index: u32, directory: &Path) -> Result<String> {
    let (filename, bytes) = mail_mime::attachment(mime, index).ok_or(Error::NotFound)?;
    let target = directory
        .join(index.to_string())
        .join(safe_file_name(&filename));
    let parent = target.parent().ok_or(Error::NotFound)?;
    std::fs::create_dir_all(parent).map_err(|error| Error::Storage(error.to_string()))?;
    std::fs::write(&target, bytes).map_err(|error| Error::Storage(error.to_string()))?;
    Ok(target.to_string_lossy().into_owned())
}

pub fn read_message_file(path: &Path) -> Result<mail_model::SavedMessage> {
    let raw = std::fs::read(path).map_err(|error| Error::Storage(error.to_string()))?;
    mail_mime::read_message(&raw)
}

pub fn readable_image(path: &Path) -> Result<Option<String>> {
    let bytes = std::fs::read(path).map_err(|error| Error::Storage(error.to_string()))?;
    let Some(png) = mail_mime::readable_png(&bytes) else {
        return Ok(None);
    };
    let target = path.with_extension("png");
    std::fs::write(&target, png).map_err(|error| Error::Storage(error.to_string()))?;
    Ok(Some(target.to_string_lossy().into_owned()))
}

#[cfg(test)]
#[path = "../../../tests/mail_sync/test_support.rs"]
pub(crate) mod test_support;

#[cfg(test)]
#[path = "../../../tests/mail_sync/lib.rs"]
mod tests;
