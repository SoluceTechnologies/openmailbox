use super::*;

#[test]
fn only_a_microsoft_mailbox_refusing_smtp_auth_sends_through_graph() {
    let blocked = Error::Server("permanent error (535): 5.7.139 Authentication unsuccessful, SmtpClientAuthentication is disabled for the Mailbox.".into());
    assert!(sends_through_graph(
        mail_model::Authentication::Microsoft,
        &blocked
    ));
    assert!(!sends_through_graph(
        mail_model::Authentication::Google,
        &blocked
    ));
    assert!(!sends_through_graph(
        mail_model::Authentication::Password,
        &blocked
    ));
    assert!(!sends_through_graph(
        mail_model::Authentication::Microsoft,
        &Error::Server("5.7.1 relay denied".into())
    ));
    assert!(!sends_through_graph(
        mail_model::Authentication::Microsoft,
        &Error::Auth
    ));
}

#[test]
fn two_copies_of_a_message_take_different_uids() {
    let mut claimed = HashSet::from([(1, 9)]);
    assert_eq!(newest_unclaimed(1, vec![4, 9], &mut claimed), Some(4));
    assert_eq!(newest_unclaimed(1, vec![4, 9], &mut claimed), None);
    assert_eq!(newest_unclaimed(2, vec![4, 9], &mut claimed), Some(9));
}

#[test]
fn a_summary_shows_the_preview_the_server_made() {
    let message = fetched_message(proto_imap::FetchedSummary {
        uid: 7,
        flags: Default::default(),
        internal_date: None,
        size: 2900,
        header: b"Subject: Hi\r\nContent-Type: text/html\r\n\r\n".to_vec(),
        text: Vec::new(),
        preview: Some("Lunch\r\n at noon?".into()),
    });
    assert_eq!(message.headers.preview.as_deref(), Some("Lunch at noon?"));
    assert_eq!(message.headers.subject.as_deref(), Some("Hi"));
}

#[test]
fn a_server_error_drops_the_connection_like_a_network_error() {
    assert!(breaks_connection(&Error::Server(
        "BAD No mailbox selected".into()
    )));
    assert!(breaks_connection(&Error::Network("connection lost".into())));
    assert!(breaks_connection(&Error::Auth));
    assert!(!breaks_connection(&Error::NotFound));
    assert!(!breaks_connection(&Error::Storage("disk full".into())));
}

#[test]
fn the_idle_disconnect_counts_from_the_last_imap_exchange() {
    let used_at = 1_000_000;
    assert_eq!(
        idle_disconnect_delay(used_at, used_at),
        CONNECTION_IDLE_TIMEOUT
    );
    assert_eq!(
        idle_disconnect_delay(used_at, used_at + 4 * 60 * 1000),
        Duration::from_secs(60)
    );
    assert_eq!(
        idle_disconnect_delay(used_at, used_at + 6 * 60 * 1000),
        Duration::ZERO
    );
}

#[test]
fn a_flag_change_the_server_refused_is_retried_for_about_a_minute() {
    let refused = Error::Server("NO [UNAVAILABLE] Temporary System Error".into());
    let mark_read = Operation::SetKeywords {
        email_ids: vec![1],
        add: vec![mail_model::Keyword::Seen],
        remove: vec![],
    };
    assert!(!gives_up(&mark_read, &refused, 1));
    assert!(!gives_up(&mark_read, &refused, 5));
    assert!(gives_up(&mark_read, &refused, 6));
    assert_eq!((1..6).map(operations::backoff_ms).sum::<i64>(), 62_000);
    assert!(!gives_up(
        &mark_read,
        &Error::Network("connection lost".into()),
        MAX_ATTEMPTS - 1
    ));
    assert!(gives_up(&mark_read, &Error::NotFound, 1));
    assert!(gives_up(
        &mark_read,
        &Error::InvalidInput("no such keyword".into()),
        1
    ));
    assert!(gives_up(
        &Operation::Delete { sources: vec![] },
        &refused,
        1
    ));
    assert!(gives_up(
        &Operation::Move {
            sources: vec![],
            target_mailbox_id: 2
        },
        &refused,
        1
    ));
    assert!(gives_up(
        &Operation::Send {
            raw: String::new(),
            envelope_from: "alice@example.com".into(),
            recipients: vec!["bob@example.com".into()]
        },
        &refused,
        1
    ));
    assert!(gives_up(
        &Operation::AppendSent { raw: String::new() },
        &refused,
        1
    ));
}

fn worker_with_folders() -> (Worker, i64, i64, i64) {
    let store = Arc::new(crate::test_support::store());
    let account = crate::test_support::account("alice");
    store.insert_account(&account).unwrap();
    let remote = |name: &str, role| mail_model::RemoteMailbox {
        remote_name: name.into(),
        name: name.into(),
        depth: 0,
        role,
        selectable: true,
    };
    store
        .replace_mailboxes(
            "alice",
            &[
                remote("INBOX", Some(MailboxRole::Inbox)),
                remote("Projects", None),
                remote("Receipts", None),
            ],
        )
        .unwrap();
    let id = |name: &str| {
        store
            .list_mailboxes(Some("alice"))
            .unwrap()
            .into_iter()
            .find(|mailbox| mailbox.name == name)
            .unwrap()
            .id
    };
    let (inbox, projects, receipts) = (id("INBOX"), id("Projects"), id("Receipts"));
    (
        worker_for(account, store, Secret::default()),
        inbox,
        projects,
        receipts,
    )
}

fn worker_for(account: Account, store: Arc<Store>, secret: Secret) -> Worker {
    let (_commands, receiver) = mpsc::unbounded_channel();
    Worker::new(
        account,
        secret,
        Secret::default(),
        TokenCache::default(),
        store,
        Events::default(),
        receiver,
    )
}

fn target_ids(worker: &mut Worker) -> Vec<i64> {
    let mut ids: Vec<i64> = worker
        .targets(None)
        .unwrap()
        .into_iter()
        .map(|mailbox| mailbox.id)
        .collect();
    ids.sort();
    ids
}

#[test]
fn a_background_sync_includes_a_folder_shown_in_all_inboxes_never_opened() {
    let (mut worker, inbox, projects, _receipts) = worker_with_folders();
    assert_eq!(target_ids(&mut worker), vec![inbox]);
    worker.store.set_mailbox_in_unified(projects, true).unwrap();
    assert_eq!(target_ids(&mut worker), vec![inbox, projects]);
    worker
        .store
        .set_mailbox_in_unified(projects, false)
        .unwrap();
    assert_eq!(target_ids(&mut worker), vec![inbox]);
}

#[test]
fn the_inbox_sync_forces_the_inbox_only_then_syncs_folders_shown_in_all_inboxes() {
    let (worker, inbox, projects, receipts) = worker_with_folders();
    assert_eq!(worker.inbox_syncs(), vec![(Some(vec![inbox]), true)]);
    worker.store.set_mailbox_in_unified(receipts, true).unwrap();
    worker.store.set_mailbox_in_unified(projects, true).unwrap();
    let syncs = worker.inbox_syncs();
    assert_eq!(syncs.len(), 2);
    assert_eq!(syncs[0], (Some(vec![inbox]), true));
    let (Some(folder_ids), force) = &syncs[1] else {
        panic!("the folders are not named");
    };
    assert!(!force);
    assert_eq!(folder_ids.len(), 2);
    assert!(folder_ids.contains(&projects) && folder_ids.contains(&receipts));
}

#[test]
fn an_unpinned_sync_leaves_the_opened_folders_in_the_active_list() {
    let (mut worker, inbox, projects, receipts) = worker_with_folders();
    worker.targets(Some(vec![receipts])).unwrap();
    worker.pin_active_mailboxes = false;
    worker.targets(Some(vec![inbox, projects])).unwrap();
    assert_eq!(worker.active_mailboxes, VecDeque::from([receipts]));
}

#[test]
fn the_inbox_sync_of_an_account_without_a_folder_list_syncs_everything_from_the_server() {
    let store = Arc::new(crate::test_support::store());
    let account = crate::test_support::account("alice");
    store.insert_account(&account).unwrap();
    let worker = worker_for(account, store, Secret::default());
    assert_eq!(worker.inbox_syncs(), vec![(None, true)]);
}

#[test]
fn a_failed_inbox_sync_skips_the_folders_shown_in_all_inboxes() {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let attempts = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let counted = attempts.clone();
    std::thread::spawn(move || {
        for connection in listener.incoming() {
            counted.fetch_add(1, Ordering::SeqCst);
            drop(connection);
        }
    });
    let store = Arc::new(crate::test_support::store());
    let mut account = crate::test_support::account("alice");
    account.imap.host = "127.0.0.1".into();
    account.imap.port = port;
    store.insert_account(&account).unwrap();
    let remote = |name: &str, role| mail_model::RemoteMailbox {
        remote_name: name.into(),
        name: name.into(),
        depth: 0,
        role,
        selectable: true,
    };
    store
        .replace_mailboxes(
            "alice",
            &[
                remote("INBOX", Some(MailboxRole::Inbox)),
                remote("Projects", None),
            ],
        )
        .unwrap();
    let projects = store
        .list_mailboxes(Some("alice"))
        .unwrap()
        .into_iter()
        .find(|mailbox| mailbox.name == "Projects")
        .unwrap()
        .id;
    store.set_mailbox_in_unified(projects, true).unwrap();
    let mut worker = worker_for(account, store, Arc::new(RwLock::new(Some("secret".into()))));
    let (reply, done) = oneshot::channel();

    tokio::runtime::Runtime::new().unwrap().block_on(async {
        worker.handle(Command::SyncInboxes { reply }).await;
        done.await.unwrap();
    });

    assert_eq!(attempts.load(Ordering::SeqCst), 2);
}

fn untrusted_certificate(server: mail_model::ServerKind) -> mail_model::UntrustedCertificate {
    mail_model::UntrustedCertificate {
        server,
        host: "mail.example.org".into(),
        port: 993,
        certificate: mail_model::CertificateInfo {
            sha256: "b".repeat(64),
            subject: "CN=mail.example.org".into(),
            issuer: "CN=mail.example.org".into(),
            not_before: None,
            not_after: None,
        },
        previously_trusted: true,
    }
}

fn worker_with_store() -> (Worker, Arc<Store>) {
    let store = Arc::new(crate::test_support::store());
    store
        .insert_account(&crate::test_support::account("alice"))
        .unwrap();
    let (_commands, receiver) = mpsc::unbounded_channel();
    let worker = Worker::new(
        crate::test_support::account("alice"),
        Secret::default(),
        Secret::default(),
        TokenCache::default(),
        store.clone(),
        Events::start(),
        receiver,
    );
    (worker, store)
}

fn hello() -> Operation {
    Operation::Send {
        raw: "Subject: Hello\r\n\r\nHello\r\n".into(),
        envelope_from: "alice@example.com".into(),
        recipients: vec!["bob@example.com".into()],
    }
}

#[test]
fn the_retry_timer_leaves_out_the_operations_of_a_blocked_server() {
    let (worker, store) = worker_with_store();
    operations::enqueue(&store, "alice", &hello()).unwrap();
    assert!(worker.next_retry_delay().is_some());

    worker
        .blocked_servers
        .insert(untrusted_certificate(mail_model::ServerKind::Smtp));
    assert_eq!(worker.next_retry_delay(), None);

    operations::enqueue(&store, "alice", &Operation::Delete { sources: vec![] }).unwrap();
    assert!(worker.next_retry_delay().is_some());

    worker
        .blocked_servers
        .insert(untrusted_certificate(mail_model::ServerKind::Imap));
    assert_eq!(worker.next_retry_delay(), None);

    worker.blocked_servers.clear();
    assert!(worker.next_retry_delay().is_some());
}

#[test]
fn the_retry_timer_still_schedules_sends_while_only_imap_is_blocked() {
    let (worker, store) = worker_with_store();
    operations::enqueue(&store, "alice", &Operation::Delete { sources: vec![] }).unwrap();
    operations::enqueue(&store, "alice", &hello()).unwrap();
    let send_id = store
        .waiting_operations("alice", operations::SEND_KIND)
        .unwrap()
        .remove(0)
        .id;
    store
        .postpone_operation(send_id, 1, now_millis() + 60_000, "network: down", None)
        .unwrap();

    worker
        .blocked_servers
        .insert(untrusted_certificate(mail_model::ServerKind::Imap));

    let delay = worker.next_retry_delay().unwrap();
    assert!(
        delay > Duration::from_secs(50) && delay <= Duration::from_secs(60),
        "{delay:?}"
    );
    store.complete_operation(send_id).unwrap();
    assert_eq!(worker.next_retry_delay(), None);
}

#[test]
fn a_status_identical_to_the_previous_one_is_not_sent_again() {
    let (mut worker, _store) = worker_with_store();
    let statuses = Arc::new(std::sync::Mutex::new(Vec::new()));
    let recorded = statuses.clone();
    worker.events.set_sink(Arc::new(move |event| {
        if let CoreEvent::SyncState { status, .. } = event {
            recorded.lock().unwrap().push(status);
        }
    }));
    let outside_coalescing = || std::thread::sleep(Duration::from_millis(150));

    worker.report(Error::UntrustedCertificate(Box::new(
        untrusted_certificate(mail_model::ServerKind::Smtp),
    )));
    outside_coalescing();
    worker.report_success();
    outside_coalescing();
    worker.report(Error::Network("unreachable".into()));
    outside_coalescing();
    worker.report(Error::Network("unreachable".into()));
    outside_coalescing();

    let kinds: Vec<_> = statuses
        .lock()
        .unwrap()
        .iter()
        .map(|status| match status {
            SyncStatus::Failed { kind, .. } => *kind,
            other => panic!("{other:?}"),
        })
        .collect();
    assert_eq!(
        kinds,
        [SyncErrorKind::UntrustedCertificate, SyncErrorKind::Network]
    );
}

#[test]
fn a_refused_flag_change_holds_back_imap_operations_but_not_sends() {
    let (mut worker, _store) = worker_with_store();
    let now = now_millis();
    assert!(!worker.holds_back("set_keywords", now));

    worker.operations_paused_until = now + 60_000;

    assert!(worker.holds_back("set_keywords", now));
    assert!(!worker.holds_back(operations::SEND_KIND, now));
    assert!(!worker.holds_back("set_keywords", now + 60_000));
}

#[test]
fn the_retry_timer_still_schedules_sends_while_imap_operations_are_paused() {
    let (mut worker, store) = worker_with_store();
    operations::enqueue(&store, "alice", &Operation::Delete { sources: vec![] }).unwrap();
    worker.operations_paused_until = now_millis() + 60_000;
    assert!(worker.next_retry_delay().unwrap() > Duration::from_secs(50));

    operations::enqueue(&store, "alice", &hello()).unwrap();

    assert!(worker.next_retry_delay().unwrap() < Duration::from_secs(1));
}

#[test]
fn a_saved_attachment_is_reused_only_when_whole_and_recent() {
    let folder = std::env::temp_dir().join(format!("attachment-fresh-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&folder).unwrap();
    let file = folder.join("report.pdf");
    assert!(!is_fresh(&file, 4), "a missing file is not reused");
    std::fs::write(&file, b"data").unwrap();
    assert!(is_fresh(&file, 4));
    assert!(
        !is_fresh(&file, 5),
        "a file of another size is fetched again"
    );
    std::fs::write(&file, b"").unwrap();
    assert!(!is_fresh(&file, 0), "an empty file is never trusted");
    assert!(!is_fresh(&folder, 4), "a folder is not a saved file");
    std::fs::write(&file, b"data").unwrap();
    let stale = std::time::SystemTime::now() - std::time::Duration::from_secs(2 * 24 * 60 * 60);
    std::fs::File::options()
        .write(true)
        .open(&file)
        .unwrap()
        .set_modified(stale)
        .unwrap();
    assert!(
        !is_fresh(&file, 4),
        "a file older than a day is fetched again"
    );
    std::fs::remove_dir_all(&folder).unwrap();
}

#[tokio::test]
async fn a_fresh_saved_attachment_opens_without_reaching_the_server() {
    let (mut worker, store) = worker_with_store();
    store
        .replace_mailboxes(
            "alice",
            &[mail_model::RemoteMailbox {
                remote_name: "INBOX".into(),
                name: "INBOX".into(),
                depth: 0,
                role: Some(mail_model::MailboxRole::Inbox),
                selectable: true,
            }],
        )
        .unwrap();
    let inbox = store
        .mailbox_by_role("alice", mail_model::MailboxRole::Inbox)
        .unwrap()
        .unwrap()
        .id;
    store
        .insert_messages(
            "alice",
            inbox,
            &[mail_model::FetchedMessage {
                uid: 1,
                flags: mail_model::Flags::default(),
                internal_date: Some(1_000),
                size: 4,
                headers: mail_model::ParsedHeaders {
                    message_id: Some("report@example.org".into()),
                    ..mail_model::ParsedHeaders::default()
                },
            }],
        )
        .unwrap();
    let email_id = store
        .list_threads(
            mail_model::ThreadScope::Mailbox(inbox),
            &mail_model::ThreadFilter::default(),
            None,
            None,
            1,
        )
        .unwrap()
        .threads[0]
        .latest
        .id;
    store
        .save_body(
            email_id,
            &mail_model::RenderedBody {
                html: None,
                text: String::new(),
                bcc: Vec::new(),
                has_remote_content: false,
                attachments: vec![mail_model::Attachment {
                    index: 0,
                    filename: "report.pdf".into(),
                    mime_type: "application/pdf".into(),
                    size: 4,
                }],
                unsubscribe: None,
                calendar: None,
            },
        )
        .unwrap();
    let directory = std::env::temp_dir().join(format!("attachment-reuse-{}", uuid::Uuid::new_v4()));
    let saved = directory.join(format!("{email_id}-0")).join("report.pdf");
    std::fs::create_dir_all(saved.parent().unwrap()).unwrap();
    std::fs::write(&saved, b"data").unwrap();

    let opened = worker
        .save_attachment(email_id, 0, directory.clone())
        .await
        .unwrap();

    assert_eq!(opened, saved.to_string_lossy());
    std::fs::remove_dir_all(&directory).unwrap();
}
