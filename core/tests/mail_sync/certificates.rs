use std::sync::Mutex;
use std::sync::atomic::Ordering;
use std::time::Duration;

use mail_model::{
    Account, Authentication, CertificateInfo, CoreEvent, Error, Keyword, MailboxRole,
    RemoteMailbox, Security, ServerConfig, ServerEndpoint, ServerKind, SyncErrorKind, SyncStatus,
    UntrustedCertificate, now_millis,
};
use mail_store::Store;
use tokio::sync::oneshot;

use crate::operations::{self, Operation};
use crate::test_support::account;
use crate::tests::{Fixture, draft_with, wait_for};
use crate::worker::Command;
use crate::{Engine, refused_sign_in};

#[allow(dead_code)]
#[path = "../mail_tls/server.rs"]
mod tls_server;

fn localhost(port: u16, trusted_certificate: Option<String>) -> ServerEndpoint {
    ServerEndpoint {
        host: "localhost".into(),
        port,
        security: Security::Tls,
        trusted_certificate,
    }
}

fn unreachable_server() -> ServerEndpoint {
    ServerEndpoint {
        host: "127.0.0.1".into(),
        port: 9,
        security: Security::Tls,
        trusted_certificate: None,
    }
}

fn imap_server(runtime: &tokio::runtime::Runtime) -> tls_server::Served {
    runtime.block_on(tls_server::serve_imap_tls(
        None,
        &["localhost"],
        tls_server::validity(-1, 30),
    ))
}

fn smtp_server(runtime: &tokio::runtime::Runtime) -> tls_server::Served {
    runtime.block_on(tls_server::serve_smtp(
        None,
        &["localhost"],
        tls_server::validity(-1, 30),
        Security::Tls,
    ))
}

fn pinned(served: &tls_server::Served) -> ServerEndpoint {
    localhost(served.port, Some(mail_tls::fingerprint(&served.der)))
}

fn connections(served: &tls_server::Served) -> usize {
    served.connections.load(Ordering::SeqCst)
}

fn received(served: &tls_server::Served, verb: &str) -> bool {
    served
        .commands
        .lock()
        .unwrap()
        .iter()
        .any(|command| command == verb)
}

fn hello() -> Operation {
    Operation::Send {
        raw: "Subject: Hello\r\n\r\nHello Bob\r\n".into(),
        envelope_from: "alice@example.com".into(),
        recipients: vec!["bob@example.org".into()],
    }
}

fn untrusted_statuses(events: &Mutex<Vec<CoreEvent>>) -> Vec<UntrustedCertificate> {
    events
        .lock()
        .unwrap()
        .iter()
        .filter_map(|event| match event {
            CoreEvent::SyncState {
                status:
                    SyncStatus::Failed {
                        kind: SyncErrorKind::UntrustedCertificate,
                        certificate: Some(certificate),
                        ..
                    },
                ..
            } => Some((**certificate).clone()),
            _ => None,
        })
        .collect()
}

fn last_status(events: &Mutex<Vec<CoreEvent>>) -> Option<SyncStatus> {
    events
        .lock()
        .unwrap()
        .iter()
        .rev()
        .find_map(|event| match event {
            CoreEvent::SyncState { status, .. } => Some(status.clone()),
            _ => None,
        })
}

impl Fixture {
    fn with_servers(
        runtime: tokio::runtime::Runtime,
        imap: ServerEndpoint,
        smtp: ServerEndpoint,
    ) -> Fixture {
        let mut alice = account("alice");
        alice.imap = imap;
        alice.smtp = smtp;
        Fixture::with_account(runtime, alice)
    }

    fn with_account(runtime: tokio::runtime::Runtime, alice: Account) -> Fixture {
        let directory =
            std::env::temp_dir().join(format!("mail-sync-certificate-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&directory).unwrap();
        {
            let store = Store::open(&directory.join("mail.db")).unwrap();
            store.insert_account(&alice).unwrap();
            store
                .replace_mailboxes(
                    "alice",
                    &[RemoteMailbox {
                        remote_name: "INBOX".into(),
                        name: "INBOX".into(),
                        depth: 0,
                        role: Some(MailboxRole::Inbox),
                        selectable: true,
                    }],
                )
                .unwrap();
        }
        let engine = Engine::open(&directory, runtime.handle().clone()).unwrap();
        engine.unlock_account("alice", "secret".into());
        Fixture { engine, runtime }
    }

    fn wait_for_worker(&self) {
        let _ = self.runtime.block_on(
            self.engine
                .request("alice", |reply| Command::FetchBody { email_id: 0, reply }),
        );
    }

    fn waiting(&self, kind: &str) -> Vec<mail_store::PendingOperation> {
        self.engine.store.waiting_operations("alice", kind).unwrap()
    }
}

#[test]
fn an_untrusted_imap_server_fails_sync_with_the_certificate() {
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let imap = imap_server(&runtime);
    let fixture = Fixture::with_servers(runtime, localhost(imap.port, None), unreachable_server());
    let events = fixture.capture_events();

    fixture.engine.sync_now(Some("alice"));

    wait_for(|| !untrusted_statuses(&events).is_empty());
    let found = untrusted_statuses(&events).remove(0);
    assert_eq!(found.server, ServerKind::Imap);
    assert_eq!(found.port, imap.port);
    assert_eq!(found.certificate.sha256, mail_tls::fingerprint(&imap.der));
    assert!(!found.previously_trusted);
    assert!(!received(&imap, "LOGIN"));
}

#[test]
fn a_blocked_imap_server_is_not_contacted_again_by_timers() {
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let imap = imap_server(&runtime);
    let fixture = Fixture::with_servers(runtime, localhost(imap.port, None), unreachable_server());
    let events = fixture.capture_events();
    let (_, email_ids) = fixture.deliver(fixture.id(MailboxRole::Inbox), 1);

    fixture
        .engine
        .set_keywords(&email_ids, &[Keyword::Flagged], &[])
        .unwrap();
    wait_for(|| !untrusted_statuses(&events).is_empty());
    let one_attempt = connections(&imap);
    assert!(one_attempt > 0);

    fixture.engine.set_background_watch(true);
    fixture.engine.accounts()["alice"].idle_refresh.notify_one();
    fixture.engine.dispatch(
        "alice",
        Command::Sync {
            mailbox_ids: None,
            force: false,
        },
    );
    let (reply, _synced) = oneshot::channel();
    fixture
        .engine
        .dispatch("alice", Command::SyncInboxes { reply });
    std::thread::sleep(Duration::from_millis(
        operations::backoff_ms(1) as u64 + 500,
    ));
    fixture.wait_for_worker();

    assert_eq!(connections(&imap), one_attempt);
    let flagged = fixture.waiting("set_keywords");
    assert_eq!(flagged.len(), 1);
    assert_eq!(flagged[0].attempts, 0);
}

#[test]
fn the_inbox_watch_stops_the_worker_at_an_untrusted_imap_server() {
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let imap = imap_server(&runtime);
    let fixture = Fixture::with_servers(runtime, localhost(imap.port, None), unreachable_server());
    let events = fixture.capture_events();

    fixture.engine.set_background_watch(true);
    wait_for(|| {
        fixture.engine.accounts()["alice"]
            .blocked_servers
            .contains(ServerKind::Imap)
    });
    let one_attempt = connections(&imap);
    fixture.engine.dispatch(
        "alice",
        Command::Sync {
            mailbox_ids: None,
            force: false,
        },
    );
    fixture.wait_for_worker();

    assert_eq!(connections(&imap), one_attempt);
    wait_for(|| !untrusted_statuses(&events).is_empty());
}

fn silent_server(runtime: &tokio::runtime::Runtime) -> u16 {
    runtime.block_on(async {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let mut held_open = Vec::new();
            while let Ok((stream, _)) = listener.accept().await {
                held_open.push(stream);
            }
        });
        port
    })
}

fn sync_statuses(events: &Mutex<Vec<CoreEvent>>) -> Vec<SyncStatus> {
    events
        .lock()
        .unwrap()
        .iter()
        .filter_map(|event| match event {
            CoreEvent::SyncState { status, .. } => Some(status.clone()),
            _ => None,
        })
        .collect()
}

#[test]
fn a_sync_while_imap_is_blocked_does_not_show_syncing() {
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let silent_imap = silent_server(&runtime);
    let fixture =
        Fixture::with_servers(runtime, localhost(silent_imap, None), unreachable_server());
    fixture.block("alice", ServerKind::Imap, &"c".repeat(64));
    let events = fixture.capture_events();
    let sync_while_blocked = || {
        fixture.engine.dispatch(
            "alice",
            Command::Sync {
                mailbox_ids: None,
                force: false,
            },
        );
        fixture.wait_for_worker();
        std::thread::sleep(Duration::from_millis(150));
    };

    sync_while_blocked();
    sync_while_blocked();

    let statuses = sync_statuses(&events);
    assert!(
        matches!(
            statuses.as_slice(),
            [SyncStatus::Failed {
                kind: SyncErrorKind::UntrustedCertificate,
                ..
            }]
        ),
        "{statuses:?}"
    );

    fixture.engine.sync_now(Some("alice"));
    wait_for(|| last_status(&events) == Some(SyncStatus::Syncing));
}

#[test]
fn a_held_send_stays_queued_while_smtp_is_blocked() {
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let imap = imap_server(&runtime);
    let smtp = smtp_server(&runtime);
    let fixture = Fixture::with_servers(runtime, pinned(&imap), localhost(smtp.port, None));
    let events = fixture.capture_events();
    let (_, email_ids) = fixture.deliver(fixture.id(MailboxRole::Inbox), 1);
    operations::enqueue(&fixture.engine.store, "alice", &hello()).unwrap();
    operations::set_keywords(
        &fixture.engine.store,
        "alice",
        &email_ids,
        &[Keyword::Flagged],
        &[],
    )
    .unwrap();

    fixture.engine.dispatch("alice", Command::DrainOperations);
    fixture.wait_for_worker();
    let one_attempt = connections(&smtp);
    for _ in 0..operations::MAX_ATTEMPTS {
        fixture.engine.dispatch("alice", Command::DrainOperations);
    }
    fixture.wait_for_worker();
    std::thread::sleep(Duration::from_millis(200));

    let held = fixture.waiting("send");
    assert_eq!(held.len(), 1);
    assert_eq!(held[0].attempts, 0);
    assert!(one_attempt > 0);
    assert_eq!(connections(&smtp), one_attempt);
    assert!(!received(&smtp, "AUTH"));
    assert!(fixture.waiting("set_keywords").is_empty());
    assert!(received(&imap, "UID"));
    assert!(
        !events
            .lock()
            .unwrap()
            .iter()
            .any(|event| matches!(event, CoreEvent::OpFailed { .. }))
    );
    assert!(!untrusted_statuses(&events).is_empty());
}

#[test]
fn a_successful_sync_keeps_the_smtp_block_visible() {
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let imap = imap_server(&runtime);
    let smtp = smtp_server(&runtime);
    let fixture = Fixture::with_servers(runtime, pinned(&imap), localhost(smtp.port, None));
    let events = fixture.capture_events();
    operations::enqueue(&fixture.engine.store, "alice", &hello()).unwrap();

    fixture.engine.sync_now(Some("alice"));
    wait_for(|| received(&imap, "SELECT") && !untrusted_statuses(&events).is_empty());
    fixture.wait_for_worker();
    std::thread::sleep(Duration::from_millis(200));

    let Some(SyncStatus::Failed {
        kind: SyncErrorKind::UntrustedCertificate,
        certificate: Some(certificate),
        ..
    }) = last_status(&events)
    else {
        panic!("{:?}", last_status(&events));
    };
    assert_eq!(certificate.server, ServerKind::Smtp);
    assert_eq!(fixture.waiting("send").len(), 1);
}

#[test]
fn sync_now_attempts_a_blocked_server_again() {
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let imap = imap_server(&runtime);
    let fixture = Fixture::with_servers(runtime, localhost(imap.port, None), unreachable_server());
    let events = fixture.capture_events();
    fixture.engine.sync_now(Some("alice"));
    wait_for(|| !untrusted_statuses(&events).is_empty());
    fixture.wait_for_worker();
    let one_attempt = connections(&imap);

    fixture.engine.dispatch(
        "alice",
        Command::Sync {
            mailbox_ids: None,
            force: false,
        },
    );
    fixture.wait_for_worker();
    assert_eq!(connections(&imap), one_attempt);

    fixture.engine.sync_now(Some("alice"));
    fixture.wait_for_worker();
    assert_eq!(connections(&imap), 2 * one_attempt);

    fixture.check();
    assert_eq!(connections(&imap), 3 * one_attempt);
}

#[test]
fn trusting_resumes_and_sends_the_held_message() {
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let smtp = smtp_server(&runtime);
    let fixture = Fixture::with_servers(runtime, unreachable_server(), localhost(smtp.port, None));
    let events = fixture.capture_events();
    fixture.engine.send(draft_with(vec![])).unwrap();
    wait_for(|| !untrusted_statuses(&events).is_empty());
    let found = untrusted_statuses(&events).remove(0);
    assert_eq!(found.server, ServerKind::Smtp);
    assert!(!received(&smtp, "DATA"));

    fixture
        .runtime
        .block_on(fixture.engine.trust_certificate(
            "alice",
            ServerKind::Smtp,
            &found.certificate.sha256,
        ))
        .unwrap();

    wait_for(|| received(&smtp, "DATA"));
    wait_for(|| {
        fixture
            .engine
            .store
            .due_operations("alice", i64::MAX)
            .unwrap()
            .is_empty()
    });
    assert!(
        !events
            .lock()
            .unwrap()
            .iter()
            .any(|event| matches!(event, CoreEvent::OpFailed { .. }))
    );
    assert_eq!(
        fixture
            .engine
            .store
            .account("alice")
            .unwrap()
            .smtp
            .trusted_certificate,
        Some(found.certificate.sha256)
    );
}

fn endpoint(host: &str, trusted_certificate: Option<&str>) -> ServerEndpoint {
    ServerEndpoint {
        host: host.into(),
        port: 9,
        security: Security::Tls,
        trusted_certificate: trusted_certificate.map(str::to_owned),
    }
}

fn untrusted_certificate(server: ServerKind, host: &str, sha256: &str) -> UntrustedCertificate {
    UntrustedCertificate {
        server,
        host: host.into(),
        port: 9,
        certificate: CertificateInfo {
            sha256: sha256.into(),
            subject: "CN=localhost".into(),
            issuer: "CN=localhost".into(),
            not_before: None,
            not_after: None,
        },
        previously_trusted: false,
    }
}

fn account_on(
    id: &str,
    imap_host: &str,
    smtp_host: &str,
    trusted_certificate: Option<&str>,
) -> Account {
    let mut configured = account(id);
    configured.imap = endpoint(imap_host, trusted_certificate);
    configured.smtp = endpoint(smtp_host, trusted_certificate);
    configured
}

impl Fixture {
    fn with_locked_accounts(accounts: &[Account]) -> Fixture {
        let directory =
            std::env::temp_dir().join(format!("mail-sync-trust-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&directory).unwrap();
        {
            let store = Store::open(&directory.join("mail.db")).unwrap();
            for configured in accounts {
                store.insert_account(configured).unwrap();
            }
        }
        let runtime = tokio::runtime::Runtime::new().unwrap();
        let engine = Engine::open(&directory, runtime.handle().clone()).unwrap();
        Fixture { engine, runtime }
    }

    fn block(&self, account_id: &str, server: ServerKind, sha256: &str) {
        let stored = self.engine.store.account(account_id).unwrap();
        let host = match server {
            ServerKind::Imap => stored.imap.host,
            ServerKind::Smtp => stored.smtp.host,
        };
        self.engine.accounts()[account_id]
            .blocked_servers
            .insert(untrusted_certificate(server, &host, sha256));
    }

    fn blocked_with(&self, account_id: &str, server: ServerKind) -> Option<String> {
        self.engine.accounts()[account_id]
            .blocked_servers
            .certificate(server)
            .map(|blocked| blocked.certificate.sha256)
    }

    fn trust(&self, account_id: &str, server: ServerKind, sha256: &str) {
        self.runtime
            .block_on(self.engine.trust_certificate(account_id, server, sha256))
            .unwrap();
    }

    fn pins(&self, account_id: &str) -> (Option<String>, Option<String>) {
        let stored = self.engine.store.account(account_id).unwrap();
        (
            stored.imap.trusted_certificate,
            stored.smtp.trusted_certificate,
        )
    }
}

#[test]
fn trusting_one_port_leaves_a_port_with_another_certificate_alone() {
    let previous = "a".repeat(64);
    let renewed_on_imap = "c".repeat(64);
    let renewed_on_smtp = "d".repeat(64);
    let fixture = Fixture::with_locked_accounts(&[account_on(
        "alice",
        "mail.example.org",
        "mail.example.org",
        Some(&previous),
    )]);
    fixture.block("alice", ServerKind::Imap, &renewed_on_imap);
    fixture.block("alice", ServerKind::Smtp, &renewed_on_smtp);

    fixture.trust("alice", ServerKind::Imap, &renewed_on_imap);

    assert_eq!(
        fixture.pins("alice"),
        (Some(renewed_on_imap.clone()), Some(previous.clone()))
    );
    assert_eq!(fixture.blocked_with("alice", ServerKind::Imap), None);
    assert_eq!(
        fixture.blocked_with("alice", ServerKind::Smtp),
        Some(renewed_on_smtp.clone())
    );

    fixture.trust("alice", ServerKind::Smtp, &renewed_on_smtp);

    assert_eq!(
        fixture.pins("alice"),
        (Some(renewed_on_imap), Some(renewed_on_smtp))
    );
    assert_eq!(fixture.blocked_with("alice", ServerKind::Smtp), None);
}

#[test]
fn trusting_copies_the_pin_to_a_port_blocked_with_the_same_certificate() {
    let previous = "a".repeat(64);
    let renewed = "c".repeat(64);
    let fixture = Fixture::with_locked_accounts(&[account_on(
        "alice",
        "mail.example.org",
        "MAIL.example.org",
        Some(&previous),
    )]);
    fixture.block("alice", ServerKind::Imap, &renewed);
    fixture.block("alice", ServerKind::Smtp, &renewed);

    fixture.trust("alice", ServerKind::Imap, &renewed);

    assert_eq!(
        fixture.pins("alice"),
        (Some(renewed.clone()), Some(renewed))
    );
    assert_eq!(fixture.blocked_with("alice", ServerKind::Smtp), None);
}

#[test]
fn trusting_leaves_the_pin_of_a_same_host_port_that_is_not_blocked() {
    let previous = "a".repeat(64);
    let renewed_on_imap = "c".repeat(64);
    let fixture = Fixture::with_locked_accounts(&[account_on(
        "alice",
        "mail.example.org",
        "mail.example.org",
        Some(&previous),
    )]);
    fixture.block("alice", ServerKind::Imap, &renewed_on_imap);

    fixture.trust("alice", ServerKind::Imap, &renewed_on_imap);

    assert_eq!(
        fixture.pins("alice"),
        (Some(renewed_on_imap), Some(previous))
    );
    assert_eq!(fixture.blocked_with("alice", ServerKind::Smtp), None);
}

#[test]
fn trusting_never_copies_to_another_host() {
    let previous = "a".repeat(64);
    let renewed = "c".repeat(64);
    let fixture = Fixture::with_locked_accounts(&[
        account_on(
            "alice",
            "imap.example.org",
            "smtp.example.org",
            Some(&previous),
        ),
        account_on(
            "bob",
            "imap.example.org",
            "imap.example.org",
            Some(&previous),
        ),
    ]);
    for account_id in ["alice", "bob"] {
        fixture.block(account_id, ServerKind::Imap, &renewed);
        fixture.block(account_id, ServerKind::Smtp, &renewed);
    }

    fixture.trust("alice", ServerKind::Imap, &renewed);

    assert_eq!(
        fixture.pins("alice"),
        (Some(renewed.clone()), Some(previous.clone()))
    );
    assert_eq!(
        fixture.blocked_with("alice", ServerKind::Smtp),
        Some(renewed.clone())
    );
    assert_eq!(
        fixture.pins("bob"),
        (Some(previous.clone()), Some(previous))
    );
    assert_eq!(fixture.blocked_with("bob", ServerKind::Imap), Some(renewed));
}

#[test]
fn trust_is_refused_for_oauth_accounts() {
    let directory = std::env::temp_dir().join(format!("mail-sync-trust-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&directory).unwrap();
    {
        let mut microsoft = account("microsoft");
        microsoft.authentication = Authentication::Microsoft;
        Store::open(&directory.join("mail.db"))
            .unwrap()
            .insert_account(&microsoft)
            .unwrap();
    }
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let engine = Engine::open(&directory, runtime.handle().clone()).unwrap();

    let refused =
        runtime.block_on(engine.trust_certificate("microsoft", ServerKind::Imap, &"b".repeat(64)));

    assert!(
        matches!(refused, Err(Error::InvalidInput(_))),
        "{refused:?}"
    );
    assert_eq!(
        engine
            .store
            .account("microsoft")
            .unwrap()
            .imap
            .trusted_certificate,
        None
    );
}

#[test]
fn an_oauth_account_behind_an_untrusted_certificate_keeps_retrying_as_before() {
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let imap = imap_server(&runtime);
    let smtp = smtp_server(&runtime);
    let mut alice = account("alice");
    alice.authentication = Authentication::Google;
    alice.imap = localhost(imap.port, None);
    alice.smtp = localhost(smtp.port, None);
    let fixture = Fixture::with_account(runtime, alice);
    *fixture.engine.accounts()["alice"].tokens.blocking_lock() =
        Some(("access".into(), now_millis() + 3_600_000));
    let events = fixture.capture_events();
    let (_, email_ids) = fixture.deliver(fixture.id(MailboxRole::Inbox), 1);
    operations::enqueue(&fixture.engine.store, "alice", &hello()).unwrap();
    operations::set_keywords(
        &fixture.engine.store,
        "alice",
        &email_ids,
        &[Keyword::Flagged],
        &[],
    )
    .unwrap();
    let attempted = |kind: &str| {
        fixture
            .waiting(kind)
            .first()
            .is_some_and(|operation| operation.attempts >= 1)
    };
    let blocked = || {
        !fixture.engine.accounts()["alice"]
            .blocked_servers
            .is_empty()
    };

    fixture.engine.dispatch("alice", Command::DrainOperations);

    wait_for(|| attempted("send") && attempted("set_keywords"));
    wait_for(|| {
        matches!(
            last_status(&events),
            Some(SyncStatus::Failed {
                kind: SyncErrorKind::Network,
                ..
            })
        )
    });
    assert!(!blocked());
    assert!(untrusted_statuses(&events).is_empty());

    let before_watch = connections(&imap);
    fixture.engine.set_background_watch(true);
    wait_for(|| connections(&imap) >= before_watch + 2);
    std::thread::sleep(Duration::from_millis(300));
    assert!(!blocked());
    assert!(untrusted_statuses(&events).is_empty());
}

#[test]
fn an_oauth_sign_in_reports_an_untrusted_certificate_as_before() {
    let untrusted = Error::UntrustedCertificate(Box::new(untrusted_certificate(
        ServerKind::Smtp,
        "smtp.example.org",
        &"b".repeat(64),
    )));
    assert!(matches!(
        refused_sign_in(untrusted, "smtp.example.org", "alice@example.com"),
        Error::Network(_)
    ));

    let runtime = tokio::runtime::Runtime::new().unwrap();
    let imap = imap_server(&runtime);
    let directory =
        std::env::temp_dir().join(format!("mail-sync-oauth-trust-{}", uuid::Uuid::new_v4()));
    let engine = Engine::open(&directory, runtime.handle().clone()).unwrap();
    let refused = runtime.block_on(engine.begin_server_sign_in(
        "alice@example.com",
        ServerConfig {
            imap: localhost(imap.port, None),
            smtp: localhost(imap.port, None),
            username: "alice@example.com".into(),
            smtp_username: None,
        },
    ));
    assert!(matches!(refused, Err(Error::Network(_))), "{refused:?}");
}
