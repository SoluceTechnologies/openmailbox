use mail_model::{
    Address, CertificateInfo, FetchedMessage, Flags, MAX_ATTACHMENTS_BYTES, MailboxRole,
    NewMessage, OutgoingAttachment, ParsedHeaders, RemoteMailbox, RenderedBody, Security,
    ServerEndpoint, ServerKind, SyncErrorKind, SyncStatus, ThreadScope, Unsubscribe,
    UnsubscribeOutcome, UntrustedCertificate, now_millis,
};

use super::*;
use crate::test_support::account;

struct Fixture {
    engine: Arc<Engine>,
    _runtime: tokio::runtime::Runtime,
}

impl Fixture {
    fn new(roles: &[(&str, MailboxRole)]) -> Fixture {
        let runtime = tokio::runtime::Runtime::new().unwrap();
        let directory =
            std::env::temp_dir().join(format!("mail-sync-engine-{}", uuid::Uuid::new_v4()));
        let engine = Engine::open(&directory, runtime.handle().clone()).unwrap();
        engine.store.insert_account(&account("alice")).unwrap();
        let mailboxes: Vec<RemoteMailbox> = roles
            .iter()
            .map(|(name, role)| RemoteMailbox {
                remote_name: (*name).into(),
                name: (*name).into(),
                depth: 0,
                role: Some(*role),
                selectable: true,
            })
            .collect();
        engine.store.replace_mailboxes("alice", &mailboxes).unwrap();
        Fixture {
            engine,
            _runtime: runtime,
        }
    }

    fn id(&self, role: MailboxRole) -> i64 {
        self.engine
            .store
            .mailbox_by_role("alice", role)
            .unwrap()
            .unwrap()
            .id
    }

    fn deliver(&self, mailbox_id: i64, uid: u32) -> (i64, Vec<i64>) {
        let headers = ParsedHeaders {
            message_id: Some(format!("{uid}@example.org")),
            from: vec![Address {
                name: None,
                email: "bob@example.org".into(),
            }],
            ..ParsedHeaders::default()
        };
        self.engine
            .store
            .insert_messages(
                "alice",
                mailbox_id,
                &[FetchedMessage {
                    uid,
                    flags: Flags::default(),
                    internal_date: Some(1),
                    size: 1,
                    headers,
                }],
            )
            .unwrap();
        let thread_id = self.threads(mailbox_id)[0];
        (
            thread_id,
            self.engine
                .store
                .thread_email_ids(mailbox_id, thread_id)
                .unwrap(),
        )
    }

    fn deliver_at(&self, uid: u32, received_at: i64, seen: bool) {
        deliver_to(&self.engine.store, "alice", uid, received_at, seen);
    }

    fn check(&self) -> Vec<NewMessage> {
        self._runtime
            .block_on(self.engine.check_new_mail(Duration::from_secs(5)))
            .unwrap()
    }

    fn threads(&self, mailbox_id: i64) -> Vec<i64> {
        self.engine
            .store
            .list_threads(
                ThreadScope::Mailbox(mailbox_id),
                &ThreadFilter::default(),
                None,
                None,
                50,
            )
            .unwrap()
            .threads
            .into_iter()
            .map(|thread| thread.thread_id)
            .collect()
    }
}

impl Fixture {
    fn with_accounts(ids: &[&str]) -> Fixture {
        let runtime = tokio::runtime::Runtime::new().unwrap();
        let directory =
            std::env::temp_dir().join(format!("mail-sync-engine-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&directory).unwrap();
        {
            let store = Store::open(&directory.join("mail.db")).unwrap();
            for id in ids {
                store.insert_account(&account(id)).unwrap();
                store
                    .replace_mailboxes(
                        id,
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
        }
        let engine = Engine::open(&directory, runtime.handle().clone()).unwrap();
        Fixture {
            engine,
            _runtime: runtime,
        }
    }

    fn capture_events(&self) -> Arc<Mutex<Vec<CoreEvent>>> {
        let events = Arc::new(Mutex::new(Vec::new()));
        let sink = events.clone();
        self.engine
            .set_event_sink(Arc::new(move |event| sink.lock().unwrap().push(event)));
        events
    }

    fn idle(&self, account_id: &str) -> Option<tokio::task::AbortHandle> {
        self.engine
            .accounts()
            .get(account_id)
            .and_then(|handle| handle.idle.as_ref().map(|idle| idle.abort_handle()))
    }

    fn announce_new_mail(&self, account_id: &str) {
        announce_new_mail(
            &self.engine.store,
            &self.engine.events,
            &self.engine.foreground,
            &self.engine.background_watch,
            account_id,
        );
    }

    fn idle_running(&self, account_id: &str) -> bool {
        self.idle(account_id)
            .is_some_and(|idle| !idle.is_finished())
    }
}

fn wait_for(condition: impl Fn() -> bool) {
    let deadline = std::time::Instant::now() + Duration::from_secs(5);
    while !condition() {
        assert!(
            std::time::Instant::now() < deadline,
            "condition not met in time"
        );
        std::thread::sleep(Duration::from_millis(20));
    }
}

fn deliver_to(store: &Store, account_id: &str, uid: u32, received_at: i64, seen: bool) {
    let inbox = store
        .mailbox_by_role(account_id, MailboxRole::Inbox)
        .unwrap()
        .unwrap()
        .id;
    store
        .insert_messages(
            account_id,
            inbox,
            &[FetchedMessage {
                uid,
                flags: Flags {
                    seen,
                    ..Flags::default()
                },
                internal_date: Some(received_at),
                size: 1,
                headers: ParsedHeaders {
                    message_id: Some(format!("{account_id}-{uid}@example.org")),
                    subject: Some(format!("Message {uid}")),
                    from: vec![Address {
                        name: None,
                        email: "bob@example.org".into(),
                    }],
                    ..ParsedHeaders::default()
                },
            }],
        )
        .unwrap();
}

const STANDARD: &[(&str, MailboxRole)] = &[
    ("INBOX", MailboxRole::Inbox),
    ("Archive", MailboxRole::Archive),
    ("Junk", MailboxRole::Junk),
    ("Trash", MailboxRole::Trash),
];

#[test]
fn a_worker_busy_since_before_the_app_was_suspended_is_replaced() {
    let fixture = Fixture::new(STANDARD);
    fixture.engine.start_worker(account("alice"), None, None);
    let heartbeat = |engine: &Engine| engine.accounts()["alice"].heartbeat.clone();
    let stuck = heartbeat(&fixture.engine);
    stuck.store(1_000, Ordering::SeqCst);

    fixture.engine.restart_stalled_workers(500);
    assert!(Arc::ptr_eq(&stuck, &heartbeat(&fixture.engine)));

    fixture.engine.restart_stalled_workers(2_000);
    assert!(!Arc::ptr_eq(&stuck, &heartbeat(&fixture.engine)));
}

#[test]
fn resolves_inbox_and_junk_by_role() {
    let fixture = Fixture::new(STANDARD);
    let (inbox, junk) = (
        fixture.id(MailboxRole::Inbox),
        fixture.id(MailboxRole::Junk),
    );
    let (thread_id, _) = fixture.deliver(inbox, 7);

    let to_junk = fixture
        .engine
        .move_thread(inbox, thread_id, Destination::Junk, Duration::ZERO)
        .unwrap();
    assert_eq!(to_junk.target_mailbox_id, Some(junk));

    let back = fixture
        .engine
        .move_thread(junk, thread_id, Destination::Inbox, Duration::ZERO)
        .unwrap();
    assert_eq!(back.target_mailbox_id, Some(inbox));
    assert_eq!(fixture.threads(inbox), vec![thread_id]);
}

#[test]
fn moving_to_junk_without_a_junk_folder_is_refused() {
    let fixture = Fixture::new(&[("INBOX", MailboxRole::Inbox), ("Trash", MailboxRole::Trash)]);
    let inbox = fixture.id(MailboxRole::Inbox);
    let (thread_id, _) = fixture.deliver(inbox, 7);

    let result = fixture
        .engine
        .move_thread(inbox, thread_id, Destination::Junk, Duration::ZERO);
    assert!(matches!(result, Err(Error::InvalidInput(_))));
}

#[test]
fn held_move_waits_until_the_hold_ends() {
    let fixture = Fixture::new(STANDARD);
    let inbox = fixture.id(MailboxRole::Inbox);
    let (thread_id, _) = fixture.deliver(inbox, 7);
    let now = now_millis();

    fixture
        .engine
        .move_thread(inbox, thread_id, Destination::Trash, Duration::from_secs(5))
        .unwrap();

    let store = &fixture.engine.store;
    assert!(store.due_operations("alice", now).unwrap().is_empty());
    assert_eq!(store.due_operations("alice", now + 5_100).unwrap().len(), 1);
}

#[test]
fn moving_back_before_the_hold_ends_cancels_the_move() {
    let fixture = Fixture::new(STANDARD);
    let (inbox, trash) = (
        fixture.id(MailboxRole::Inbox),
        fixture.id(MailboxRole::Trash),
    );
    let (thread_id, _) = fixture.deliver(inbox, 7);

    let relocation = fixture
        .engine
        .move_thread(inbox, thread_id, Destination::Trash, Duration::from_secs(5))
        .unwrap();
    fixture
        .engine
        .move_emails(
            &relocation.email_ids,
            trash,
            Destination::Mailbox(inbox),
            Duration::ZERO,
        )
        .unwrap();

    let pending_sources: usize = fixture
        .engine
        .store
        .waiting_operations("alice", "move")
        .unwrap()
        .into_iter()
        .map(
            |operation| match serde_json::from_str(&operation.payload).unwrap() {
                Operation::Move { sources, .. } => sources.len(),
                _ => 0,
            },
        )
        .sum();
    assert_eq!(pending_sources, 0);
    assert_eq!(fixture.threads(inbox), vec![thread_id]);
    assert!(fixture.threads(trash).is_empty());
}

#[test]
fn move_returns_the_moved_emails_and_target() {
    let fixture = Fixture::new(STANDARD);
    let (inbox, trash) = (
        fixture.id(MailboxRole::Inbox),
        fixture.id(MailboxRole::Trash),
    );
    let (thread_id, email_ids) = fixture.deliver(inbox, 7);

    let relocation = fixture
        .engine
        .move_thread(inbox, thread_id, Destination::Trash, Duration::ZERO)
        .unwrap();
    assert_eq!(relocation.email_ids, email_ids);
    assert_eq!(relocation.target_mailbox_id, Some(trash));

    let deletion = fixture
        .engine
        .move_thread(trash, thread_id, Destination::Trash, Duration::ZERO)
        .unwrap();
    assert_eq!(deletion.email_ids, email_ids);
    assert_eq!(deletion.target_mailbox_id, None);
}

#[test]
fn move_messages_leaves_every_mailbox_holding_the_message() {
    let roles = [
        ("INBOX", MailboxRole::Inbox),
        ("Trash", MailboxRole::Trash),
        ("Sent", MailboxRole::Sent),
    ];
    let fixture = Fixture::new(&roles);
    let (inbox, trash, sent) = (
        fixture.id(MailboxRole::Inbox),
        fixture.id(MailboxRole::Trash),
        fixture.id(MailboxRole::Sent),
    );
    let (thread_id, inbox_ids) = fixture.deliver(inbox, 7);
    let reply_id = send_reply(&fixture, sent, thread_id, inbox);

    let moves = fixture
        .engine
        .move_messages(&[reply_id], inbox, Destination::Trash, Duration::ZERO)
        .unwrap();
    assert_eq!(
        moves,
        vec![(
            sent,
            Relocation {
                email_ids: vec![reply_id],
                target_mailbox_id: Some(trash),
            }
        )]
    );
    let remaining = fixture
        .engine
        .store
        .thread_emails(thread_id, Some(inbox))
        .unwrap();
    assert!(remaining.iter().all(|email| email.id != reply_id));

    fixture
        .engine
        .move_thread(inbox, thread_id, Destination::Trash, Duration::ZERO)
        .unwrap();
    let deletion = fixture
        .engine
        .move_messages(&inbox_ids, trash, Destination::Trash, Duration::ZERO)
        .unwrap();
    assert_eq!(
        deletion,
        vec![(
            trash,
            Relocation {
                email_ids: inbox_ids,
                target_mailbox_id: None,
            }
        )]
    );
}

fn send_reply(fixture: &Fixture, sent: i64, thread_id: i64, context_mailbox_id: i64) -> i64 {
    let earlier_ids: Vec<i64> = fixture
        .engine
        .store
        .thread_emails(thread_id, Some(context_mailbox_id))
        .unwrap()
        .into_iter()
        .map(|email| email.id)
        .collect();
    fixture
        .engine
        .store
        .insert_messages(
            "alice",
            sent,
            &[FetchedMessage {
                uid: 3,
                flags: Flags::default(),
                internal_date: Some(2),
                size: 1,
                headers: ParsedHeaders {
                    message_id: Some("reply@example.org".into()),
                    references: vec!["7@example.org".into()],
                    from: vec![Address {
                        name: None,
                        email: "alice@example.org".into(),
                    }],
                    ..ParsedHeaders::default()
                },
            }],
        )
        .unwrap();
    fixture
        .engine
        .store
        .thread_emails(thread_id, Some(context_mailbox_id))
        .unwrap()
        .into_iter()
        .map(|email| email.id)
        .find(|email_id| !earlier_ids.contains(email_id))
        .unwrap()
}

#[test]
fn move_messages_from_a_trash_thread_moves_a_sent_reply_out_of_sent() {
    let roles = [
        ("INBOX", MailboxRole::Inbox),
        ("Trash", MailboxRole::Trash),
        ("Sent", MailboxRole::Sent),
    ];
    let fixture = Fixture::new(&roles);
    let (inbox, trash, sent) = (
        fixture.id(MailboxRole::Inbox),
        fixture.id(MailboxRole::Trash),
        fixture.id(MailboxRole::Sent),
    );
    let (thread_id, _) = fixture.deliver(inbox, 7);
    fixture
        .engine
        .move_thread(inbox, thread_id, Destination::Trash, Duration::ZERO)
        .unwrap();
    let reply_id = send_reply(&fixture, sent, thread_id, trash);

    let moves = fixture
        .engine
        .move_messages(&[reply_id], trash, Destination::Trash, Duration::ZERO)
        .unwrap();

    assert_eq!(
        moves,
        vec![(
            sent,
            Relocation {
                email_ids: vec![reply_id],
                target_mailbox_id: Some(trash),
            }
        )]
    );
    assert!(fixture.threads(sent).is_empty());
    assert_eq!(fixture.threads(trash), vec![thread_id]);
}

fn insert_copy(fixture: &Fixture, mailbox_id: i64, uid: u32, message_id: &str) {
    fixture
        .engine
        .store
        .insert_messages(
            "alice",
            mailbox_id,
            &[FetchedMessage {
                uid,
                flags: Flags::default(),
                internal_date: Some(1),
                size: 1,
                headers: ParsedHeaders {
                    message_id: Some(message_id.into()),
                    from: vec![Address {
                        name: None,
                        email: "bob@example.org".into(),
                    }],
                    ..ParsedHeaders::default()
                },
            }],
        )
        .unwrap();
}

#[test]
fn move_messages_moves_a_message_held_in_two_mailboxes_from_both() {
    let roles = [
        ("INBOX", MailboxRole::Inbox),
        ("Trash", MailboxRole::Trash),
        ("Archive", MailboxRole::Archive),
    ];
    let fixture = Fixture::new(&roles);
    let (inbox, trash, archive) = (
        fixture.id(MailboxRole::Inbox),
        fixture.id(MailboxRole::Trash),
        fixture.id(MailboxRole::Archive),
    );
    let (_, email_ids) = fixture.deliver(inbox, 7);
    insert_copy(&fixture, archive, 4, "7@example.org");

    let moves = fixture
        .engine
        .move_messages(&email_ids, inbox, Destination::Trash, Duration::ZERO)
        .unwrap();
    let mut expected = vec![inbox, archive];
    expected.sort();
    assert_eq!(
        moves,
        expected
            .into_iter()
            .map(|source| (
                source,
                Relocation {
                    email_ids: email_ids.clone(),
                    target_mailbox_id: Some(trash),
                }
            ))
            .collect::<Vec<_>>()
    );
    assert!(fixture.threads(inbox).is_empty());
    assert!(fixture.threads(archive).is_empty());
}

#[test]
fn move_messages_from_trash_deletes_only_the_trash_copy() {
    let roles = [("INBOX", MailboxRole::Inbox), ("Trash", MailboxRole::Trash)];
    let fixture = Fixture::new(&roles);
    let (inbox, trash) = (
        fixture.id(MailboxRole::Inbox),
        fixture.id(MailboxRole::Trash),
    );
    let (thread_id, email_ids) = fixture.deliver(inbox, 7);
    insert_copy(&fixture, trash, 4, "7@example.org");

    let moves = fixture
        .engine
        .move_messages(&email_ids, trash, Destination::Trash, Duration::ZERO)
        .unwrap();
    assert_eq!(
        moves,
        vec![(
            trash,
            Relocation {
                email_ids: email_ids.clone(),
                target_mailbox_id: None,
            }
        )]
    );
    assert_eq!(fixture.threads(inbox), vec![thread_id]);
}

fn draft_with(attachments: Vec<OutgoingAttachment>) -> Draft {
    Draft {
        account_id: "alice".into(),
        to: vec![Address {
            name: None,
            email: "bob@example.org".into(),
        }],
        cc: vec![],
        bcc: vec![],
        subject: "Documents".into(),
        body_text: "Voici.".into(),
        body_html: None,
        in_reply_to_email_id: None,
        draft_email_id: None,
        attachments,
        from: None,
        calendar: None,
    }
}

fn file_of_size(size: u64) -> String {
    let path = std::env::temp_dir().join(format!("attachment-{}", uuid::Uuid::new_v4()));
    std::fs::File::create(&path).unwrap().set_len(size).unwrap();
    path.to_string_lossy().into_owned()
}

#[test]
fn send_rejects_attachments_over_25_megabytes() {
    let fixture = Fixture::new(STANDARD);
    let attachment = |size| OutgoingAttachment {
        path: file_of_size(size),
        filename: "scan.pdf".into(),
        mime_type: "application/pdf".into(),
    };
    let result = fixture.engine.send(draft_with(vec![
        attachment(MAX_ATTACHMENTS_BYTES - 10),
        attachment(11),
    ]));
    assert!(matches!(result, Err(Error::InvalidInput(_))));
    assert!(
        fixture
            .engine
            .store
            .waiting_operations("alice", "send")
            .unwrap()
            .is_empty()
    );
}

#[test]
fn send_reports_a_missing_attachment_file() {
    let fixture = Fixture::new(STANDARD);
    let result = fixture.engine.send(draft_with(vec![OutgoingAttachment {
        path: "/nonexistent/contrat.pdf".into(),
        filename: "contrat.pdf".into(),
        mime_type: "application/pdf".into(),
    }]));
    assert!(matches!(result, Err(Error::InvalidInput(message)) if message.contains("contrat.pdf")));
}

#[test]
fn send_queues_a_message_carrying_its_attachments() {
    let fixture = Fixture::new(STANDARD);
    fixture
        .engine
        .send(draft_with(vec![OutgoingAttachment {
            path: file_of_size(2_048),
            filename: "plan.pdf".into(),
            mime_type: "application/pdf".into(),
        }]))
        .unwrap();
    let queued = fixture
        .engine
        .store
        .waiting_operations("alice", "send")
        .unwrap();
    let Operation::Send { raw, .. } = serde_json::from_str(&queued[0].payload).unwrap() else {
        panic!("not a send");
    };
    let rendered = mail_mime::render(raw.as_bytes()).unwrap();
    assert_eq!(rendered.attachments[0].filename, "plan.pdf");
    assert_eq!(rendered.attachments[0].size, 2_048);
}

#[test]
fn send_from_an_identity_uses_it_as_sender_and_envelope() {
    let fixture = Fixture::new(STANDARD);
    let mut draft = draft_with(vec![]);
    draft.from = Some(Address {
        name: Some("Support".into()),
        email: "info@shop.example".into(),
    });
    fixture.engine.send(draft).unwrap();
    let queued = fixture
        .engine
        .store
        .waiting_operations("alice", "send")
        .unwrap();
    let Operation::Send {
        raw, envelope_from, ..
    } = serde_json::from_str(&queued[0].payload).unwrap()
    else {
        panic!("not a send");
    };
    assert_eq!(envelope_from, "info@shop.example");
    assert!(raw.contains("From: Support <info@shop.example>"));
    assert!(
        raw.lines()
            .any(|line| line.starts_with("Message-ID:") && line.ends_with("@shop.example>"))
    );
}

const WITH_DRAFTS: &[(&str, MailboxRole)] = &[
    ("INBOX", MailboxRole::Inbox),
    ("Drafts", MailboxRole::Drafts),
    ("Trash", MailboxRole::Trash),
];

fn queued_raw(fixture: &Fixture, kind: &str) -> String {
    let queued = fixture
        .engine
        .store
        .waiting_operations("alice", kind)
        .unwrap();
    match serde_json::from_str(&queued.last().unwrap().payload).unwrap() {
        Operation::AppendDraft { raw } | Operation::Send { raw, .. } => raw,
        _ => panic!("no message in {kind}"),
    }
}

#[test]
fn a_draft_without_recipients_is_queued_for_the_drafts_mailbox_with_its_bcc() {
    let fixture = Fixture::new(WITH_DRAFTS);
    let mut draft = draft_with(vec![]);
    draft.to.clear();
    draft.bcc = vec![Address {
        name: None,
        email: "carol@example.org".into(),
    }];
    fixture.engine.save_draft(draft).unwrap();
    let rendered = mail_mime::render(queued_raw(&fixture, "append_draft").as_bytes()).unwrap();
    assert_eq!(rendered.bcc[0].email, "carol@example.org");
    assert!(rendered.text.contains("Voici."));
}

#[test]
fn saving_a_draft_needs_a_drafts_mailbox() {
    let fixture = Fixture::new(STANDARD);
    assert!(matches!(
        fixture.engine.save_draft(draft_with(vec![])),
        Err(Error::InvalidInput(_))
    ));
}

#[test]
fn saving_or_sending_a_resumed_draft_removes_the_previous_copy() {
    for send in [false, true] {
        let fixture = Fixture::new(WITH_DRAFTS);
        let drafts = fixture.id(MailboxRole::Drafts);
        let (_, email_ids) = fixture.deliver(drafts, 4);
        let mut draft = draft_with(vec![]);
        draft.draft_email_id = Some(email_ids[0]);
        if send {
            fixture.engine.send(draft).unwrap();
        } else {
            fixture.engine.save_draft(draft).unwrap();
        }
        assert!(fixture.threads(drafts).is_empty());
        let deletions = fixture
            .engine
            .store
            .waiting_operations("alice", "delete")
            .unwrap();
        let Operation::Delete { sources } = serde_json::from_str(&deletions[0].payload).unwrap()
        else {
            panic!("not a deletion");
        };
        assert_eq!(sources[0].uid, Some(4));
    }
}

#[test]
fn a_resumed_reply_is_sent_in_its_conversation() {
    let fixture = Fixture::new(WITH_DRAFTS);
    let drafts = fixture.id(MailboxRole::Drafts);
    fixture
        .engine
        .store
        .insert_messages(
            "alice",
            drafts,
            &[FetchedMessage {
                uid: 4,
                flags: Flags::default(),
                internal_date: Some(1),
                size: 1,
                headers: ParsedHeaders {
                    message_id: Some("draft@example.org".into()),
                    in_reply_to: Some("question@example.org".into()),
                    references: vec!["root@example.org".into(), "question@example.org".into()],
                    ..ParsedHeaders::default()
                },
            }],
        )
        .unwrap();
    let thread_id = fixture.threads(drafts)[0];
    let mut draft = draft_with(vec![]);
    draft.draft_email_id = Some(
        fixture
            .engine
            .store
            .thread_email_ids(drafts, thread_id)
            .unwrap()[0],
    );
    fixture.engine.send(draft).unwrap();
    let raw = queued_raw(&fixture, "send");
    assert!(raw.contains("In-Reply-To: <question@example.org>"));
    assert!(raw.contains("References: <root@example.org> <question@example.org>"));
}

fn newsletter(fixture: &Fixture, unsubscribe: Unsubscribe) -> i64 {
    let (_, email_ids) = fixture.deliver(fixture.id(MailboxRole::Inbox), 9);
    fixture
        .engine
        .store
        .save_body(
            email_ids[0],
            &RenderedBody {
                html: None,
                text: "News".into(),
                bcc: Vec::new(),
                has_remote_content: false,
                attachments: vec![],
                unsubscribe: Some(unsubscribe),
                calendar: None,
            },
        )
        .unwrap();
    email_ids[0]
}

#[test]
fn one_click_unsubscribe_posts_the_form() {
    use std::io::{Read, Write};
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        let mut request = Vec::new();
        let mut chunk = [0; 1024];
        loop {
            let read = stream.read(&mut chunk).unwrap();
            request.extend_from_slice(&chunk[..read]);
            let text = String::from_utf8_lossy(&request).into_owned();
            let Some((head, body)) = text.split_once("\r\n\r\n") else {
                continue;
            };
            let length = head
                .lines()
                .find_map(|line| {
                    line.to_ascii_lowercase()
                        .strip_prefix("content-length:")
                        .map(|value| value.trim().parse::<usize>().unwrap())
                })
                .unwrap_or(0);
            if body.len() >= length || read == 0 {
                break;
            }
        }
        stream
            .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
            .unwrap();
        String::from_utf8_lossy(&request).into_owned()
    });
    let fixture = Fixture::new(STANDARD);
    let email_id = newsletter(
        &fixture,
        Unsubscribe {
            https_url: Some(format!("http://127.0.0.1:{port}/u?id=1")),
            mailto: None,
            one_click: true,
        },
    );

    let outcome = fixture.engine.unsubscribe(email_id).unwrap();

    let request = server.join().unwrap();
    assert_eq!(outcome, UnsubscribeOutcome::Done);
    assert!(request.starts_with("POST /u?id=1 "));
    assert!(request.ends_with("List-Unsubscribe=One-Click"));
}

#[test]
fn mailto_unsubscribe_queues_a_message() {
    let fixture = Fixture::new(STANDARD);
    let email_id = newsletter(
        &fixture,
        Unsubscribe {
            https_url: None,
            mailto: Some("mailto:leave@x.example?subject=stop%20now".into()),
            one_click: false,
        },
    );

    let outcome = fixture.engine.unsubscribe(email_id).unwrap();

    assert_eq!(outcome, UnsubscribeOutcome::Done);
    let queued = fixture
        .engine
        .store
        .waiting_operations("alice", "send")
        .unwrap();
    let Operation::Send {
        raw, recipients, ..
    } = serde_json::from_str(&queued[0].payload).unwrap()
    else {
        panic!("not a send");
    };
    assert_eq!(recipients, vec!["leave@x.example"]);
    assert!(raw.contains("Subject: stop now"));
    assert!(
        fixture
            .engine
            .suggest_addresses("leave", 5)
            .unwrap()
            .is_empty()
    );
}

#[test]
fn a_one_click_unsubscribe_that_fails_opens_the_list_page() {
    let fixture = Fixture::new(STANDARD);
    let email_id = newsletter(
        &fixture,
        Unsubscribe {
            https_url: Some("http://127.0.0.1:9/unsubscribe".into()),
            mailto: None,
            one_click: true,
        },
    );

    assert_eq!(
        fixture.engine.unsubscribe(email_id).unwrap(),
        UnsubscribeOutcome::OpenInBrowser {
            url: "http://127.0.0.1:9/unsubscribe".into()
        }
    );
}

#[test]
fn web_only_unsubscribe_asks_the_app_to_open_it() {
    let fixture = Fixture::new(STANDARD);
    let email_id = newsletter(
        &fixture,
        Unsubscribe {
            https_url: Some("https://x.example/u".into()),
            mailto: None,
            one_click: false,
        },
    );

    assert_eq!(
        fixture.engine.unsubscribe(email_id).unwrap(),
        UnsubscribeOutcome::OpenInBrowser {
            url: "https://x.example/u".into()
        }
    );
}

#[test]
fn sending_makes_recipients_suggestions() {
    let fixture = Fixture::new(STANDARD);
    fixture.engine.send(draft_with(vec![])).unwrap();
    assert_eq!(
        fixture.engine.suggest_addresses("bob", 8).unwrap()[0].email,
        "bob@example.org"
    );
}

fn subjects(found: &[NewMessage]) -> Vec<String> {
    found
        .iter()
        .map(|message| message.email.subject.clone().unwrap_or_default())
        .collect()
}

#[test]
fn returns_each_new_unread_message_once() {
    let fixture = Fixture::new(STANDARD);
    fixture.deliver_at(1, 100, false);
    fixture.deliver_at(2, 200, true);
    fixture.deliver_at(3, 300, false);

    assert_eq!(subjects(&fixture.check()), vec!["Message 1", "Message 3"]);
    assert!(fixture.check().is_empty());

    fixture.deliver_at(4, 400, false);
    assert_eq!(subjects(&fixture.check()), vec!["Message 4"]);
}

#[test]
fn notifies_mail_received_in_the_same_second_as_the_last_check() {
    let fixture = Fixture::new(STANDARD);
    fixture.deliver_at(1, 100_000, false);
    assert_eq!(subjects(&fixture.check()), vec!["Message 1"]);

    fixture.deliver_at(2, 100_000, false);
    assert_eq!(subjects(&fixture.check()), vec!["Message 2"]);
    assert!(fixture.check().is_empty());
}

#[test]
fn older_mail_synced_late_is_not_notified() {
    let fixture = Fixture::new(STANDARD);
    fixture.deliver_at(1, 100_000, false);
    fixture.check();
    fixture.deliver_at(2, 50_000, false);
    assert!(fixture.check().is_empty());
}

#[test]
fn going_to_background_skips_mail_already_in_the_app() {
    let fixture = Fixture::new(STANDARD);
    fixture.deliver_at(1, 100, false);
    fixture.engine.on_background();
    assert!(fixture.check().is_empty());
}

#[test]
fn a_future_dated_mail_does_not_hide_later_mail() {
    let fixture = Fixture::new(STANDARD);
    fixture.deliver_at(1, now_millis() + 3 * 3_600_000, false);
    fixture.check();
    fixture.deliver_at(2, now_millis(), false);
    assert_eq!(subjects(&fixture.check()), vec!["Message 2"]);
}

#[test]
fn only_unread_mail_still_in_an_inbox_counts_as_unread_in_the_inbox() {
    let fixture = Fixture::new(STANDARD);
    fixture.deliver_at(1, now_millis(), false);
    fixture.deliver_at(2, now_millis(), true);
    fixture.deliver_at(3, now_millis(), false);
    let ids: Vec<i64> = fixture
        .engine
        .store
        .take_new_mail("alice")
        .unwrap()
        .into_iter()
        .map(|message| message.email.id)
        .collect();
    let inbox = fixture.id(MailboxRole::Inbox);
    fixture.engine.store.remove_uids(inbox, &[3]).unwrap();
    let mut asked = ids.clone();
    asked.push(ids[0] + 1);
    assert_eq!(
        fixture.engine.store.unread_inbox_email_ids(&asked).unwrap(),
        vec![ids[0]]
    );
}

#[test]
fn a_mail_is_taken_once() {
    let fixture = Fixture::new(STANDARD);
    fixture.deliver_at(1, now_millis(), false);
    assert_eq!(
        fixture.engine.store.take_new_mail("alice").unwrap().len(),
        1
    );
    assert!(
        fixture
            .engine
            .store
            .take_new_mail("alice")
            .unwrap()
            .is_empty()
    );
    assert!(fixture.check().is_empty());
}

#[test]
fn has_new_mail_consumes_nothing() {
    let fixture = Fixture::new(STANDARD);
    fixture.deliver_at(1, now_millis(), false);
    assert!(fixture.engine.store.has_new_mail("alice").unwrap());
    assert_eq!(fixture.check().len(), 1);
    assert!(!fixture.engine.store.has_new_mail("alice").unwrap());
}

#[test]
fn new_mail_is_announced_in_the_background_without_being_taken() {
    let fixture = Fixture::with_accounts(&["alice"]);
    let events = fixture.capture_events();
    fixture.engine.set_background_watch(true);
    fixture.engine.on_background();
    fixture.deliver_at(1, now_millis(), false);
    fixture.announce_new_mail("alice");
    wait_for(|| {
        events.lock().unwrap().contains(&CoreEvent::NewMail {
            account_id: "alice".into(),
        })
    });
    assert_eq!(fixture.check().len(), 1);
}

#[test]
fn nothing_is_announced_in_the_foreground_or_without_background_watch() {
    let fixture = Fixture::with_accounts(&["alice"]);
    let events = fixture.capture_events();
    fixture.deliver_at(1, now_millis(), false);
    fixture.engine.on_foreground();
    fixture.engine.set_background_watch(true);
    fixture.announce_new_mail("alice");
    fixture.engine.set_background_watch(false);
    fixture.engine.on_background();
    fixture.deliver_at(2, now_millis(), false);
    fixture.announce_new_mail("alice");
    std::thread::sleep(Duration::from_millis(200));
    assert!(
        !events
            .lock()
            .unwrap()
            .iter()
            .any(|event| matches!(event, CoreEvent::NewMail { .. }))
    );
}

#[test]
fn background_watch_keeps_idle_running_after_on_background() {
    let fixture = Fixture::with_accounts(&["alice"]);
    fixture.engine.set_background_watch(true);
    fixture.engine.on_background();
    assert!(fixture.idle_running("alice"));
    fixture.engine.set_background_watch(false);
    wait_for(|| !fixture.idle_running("alice"));
}

#[test]
fn a_locked_account_does_not_stop_the_others_from_being_watched() {
    let fixture = Fixture::with_accounts(&["alice", "carol"]);
    fixture.engine.unlock_account("alice", "secret".into());
    fixture.engine.set_background_watch(true);
    fixture.engine.on_background();
    assert!(fixture.idle_running("alice"));
}

#[test]
fn a_background_check_keeps_a_running_idle_watch() {
    let fixture = Fixture::with_accounts(&["alice"]);
    fixture.engine.set_background_watch(true);
    fixture.engine.on_background();
    let watch_before_check = fixture.idle("alice").unwrap();
    fixture.check();
    std::thread::sleep(Duration::from_millis(200));
    assert!(!watch_before_check.is_finished());
}

#[test]
fn a_background_check_restarts_a_finished_idle_watch() {
    let fixture = Fixture::with_accounts(&["alice"]);
    fixture.engine.set_background_watch(true);
    fixture.engine.on_background();
    let finished_watch = fixture.idle("alice").unwrap();
    finished_watch.abort();
    wait_for(|| finished_watch.is_finished());
    fixture.check();
    assert!(fixture.idle_running("alice"));
}

#[test]
fn a_background_check_replaces_a_stalled_worker() {
    let fixture = Fixture::with_accounts(&["alice"]);
    fixture.engine.set_background_watch(true);
    fixture.engine.on_background();
    fixture
        .engine
        .accounts()
        .get("alice")
        .unwrap()
        .worker
        .abort();
    wait_for(|| {
        fixture
            .engine
            .accounts()
            .get("alice")
            .unwrap()
            .worker
            .is_finished()
    });
    fixture.check();
    assert!(
        !fixture
            .engine
            .accounts()
            .get("alice")
            .unwrap()
            .worker
            .is_finished()
    );
}

#[test]
fn a_restarted_worker_gets_a_fresh_idle_watch() {
    let fixture = Fixture::with_accounts(&["alice"]);
    fixture.engine.set_background_watch(true);
    let before = fixture.idle("alice").unwrap();
    fixture
        .engine
        .accounts()
        .get("alice")
        .unwrap()
        .worker
        .abort();
    wait_for(|| {
        fixture
            .engine
            .accounts()
            .get("alice")
            .unwrap()
            .worker
            .is_finished()
    });
    fixture.engine.restart_stalled_workers(0);
    wait_for(|| before.is_finished());
    assert!(fixture.idle_running("alice"));
}

#[test]
fn mail_present_when_an_account_is_added_is_not_notified() {
    let fixture = Fixture::new(STANDARD);
    fixture.deliver_at(1, now_millis() - 60_000, false);
    fixture
        .engine
        .store
        .set_notified_until("alice", now_millis())
        .unwrap();
    assert!(fixture.check().is_empty());
}

#[test]
fn an_unreachable_account_does_not_hide_the_others() {
    let directory = std::env::temp_dir().join(format!("mail-sync-check-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&directory).unwrap();
    {
        let store = Store::open(&directory.join("mail.db")).unwrap();
        let mut unreachable = account("carol");
        unreachable.imap = mail_model::ServerEndpoint {
            host: "127.0.0.1".into(),
            port: 9,
            security: mail_model::Security::Tls,
            trusted_certificate: None,
        };
        store.insert_account(&unreachable).unwrap();
        store.insert_account(&account("alice")).unwrap();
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
        deliver_to(&store, "alice", 1, 100, false);
    }
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let engine = Engine::open(&directory, runtime.handle().clone()).unwrap();
    engine.unlock_account("carol", "secret".into());

    let started = std::time::Instant::now();
    let found = runtime
        .block_on(engine.check_new_mail(Duration::from_secs(5)))
        .unwrap();

    assert_eq!(subjects(&found), vec!["Message 1"]);
    assert!(started.elapsed() < Duration::from_secs(5));
}

#[test]
fn a_mail_server_refusing_a_fresh_token_names_itself_and_the_address() {
    assert!(matches!(
        refused_sign_in(Error::Auth, "outlook.office365.com", "alice@gmail.com"),
        Error::Server(message)
            if message == "outlook.office365.com refused the sign-in of alice@gmail.com"
    ));
    assert!(matches!(
        refused_sign_in(Error::Network("down".into()), "smtp.office365.com", "a@b.c"),
        Error::Network(message) if message == "down"
    ));
}

#[test]
fn an_address_already_added_is_refused_before_connecting() {
    let directory =
        std::env::temp_dir().join(format!("mail-sync-duplicate-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&directory).unwrap();
    Store::open(&directory.join("mail.db"))
        .unwrap()
        .insert_account(&account("carol"))
        .unwrap();
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let engine = Engine::open(&directory, runtime.handle().clone()).unwrap();
    let unreachable = mail_model::ServerEndpoint {
        host: "unreachable.invalid".into(),
        port: 993,
        security: mail_model::Security::Tls,
        trusted_certificate: None,
    };
    let config = AccountConfig {
        email: " Carol@Example.com ".into(),
        display_name: "Carol".into(),
        username: "carol".into(),
        smtp_username: None,
        imap: unreachable.clone(),
        smtp: unreachable,
    };
    assert!(matches!(
        runtime.block_on(engine.add_account(config, "secret".into(), None)),
        Err(Error::AccountExists)
    ));
    assert_eq!(engine.list_accounts().unwrap().len(), 1);
}

#[test]
fn an_account_signs_in_again_where_it_first_signed_in() {
    let directory = std::env::temp_dir().join(format!("mail-sync-again-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&directory).unwrap();
    {
        let store = Store::open(&directory.join("mail.db")).unwrap();
        let mut server = account("server");
        server.authentication = Authentication::Server;
        server.oauth_server = Some(mail_model::OAuthServer {
            issuer: "https://mail.example.org".into(),
            authorization_endpoint: "https://mail.example.org/login".into(),
            token_endpoint: "https://mail.example.org/auth/token".into(),
            client_id: "swc1.abc".into(),
        });
        store.insert_account(&server).unwrap();
        let mut microsoft = account("microsoft");
        microsoft.authentication = Authentication::Microsoft;
        store.insert_account(&microsoft).unwrap();
        store.insert_account(&account("password")).unwrap();
    }
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let engine = Engine::open(&directory, runtime.handle().clone()).unwrap();
    let query = |url: &str| -> std::collections::HashMap<String, String> {
        url::Url::parse(url)
            .unwrap()
            .query_pairs()
            .into_owned()
            .collect()
    };

    let server = engine.begin_account_sign_in("server").unwrap();
    assert!(server.url.starts_with("https://mail.example.org/login?"));
    assert_eq!(query(&server.url)["client_id"], "swc1.abc");
    assert_eq!(query(&server.url)["login_hint"], "server@example.com");
    assert_eq!(server.redirect_uri, "com.soluce.openmailbox:/oauth");

    let microsoft = engine.begin_account_sign_in("microsoft").unwrap();
    assert!(
        microsoft
            .url
            .starts_with("https://login.microsoftonline.com/")
    );
    assert_eq!(query(&microsoft.url)["login_hint"], "microsoft@example.com");

    assert!(matches!(
        engine.begin_account_sign_in("password"),
        Err(Error::InvalidInput(_))
    ));
}

#[test]
fn an_oauth_sign_in_only_accepts_the_answer_to_its_own_request() {
    let directory = std::env::temp_dir().join(format!("mail-sync-oauth-{}", uuid::Uuid::new_v4()));
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let engine = Engine::open(&directory, runtime.handle().clone()).unwrap();
    assert!(matches!(
        runtime.block_on(engine.add_oauth_account("openmailbox://oauth?code=x&state=y", "")),
        Err(Error::InvalidInput(_))
    ));
    engine
        .begin_sign_in(Authentication::Microsoft, None)
        .unwrap();
    assert!(matches!(
        runtime.block_on(engine.add_oauth_account("openmailbox://oauth?code=x&state=forged", "")),
        Err(Error::InvalidInput(_))
    ));
    assert!(engine.list_accounts().unwrap().is_empty());
}

const TINY_JXL: [u8; 42] = [
    0xff, 0x0a, 0x30, 0x54, 0x10, 0x09, 0x08, 0x06, 0x01, 0x00, 0x78, 0x00, 0x4b, 0x38, 0x41, 0x3c,
    0xb6, 0x3a, 0x51, 0xfe, 0x00, 0x47, 0x1e, 0xa0, 0x85, 0xb8, 0x27, 0x1a, 0x48, 0x45, 0x84, 0x1b,
    0x71, 0x4f, 0xa8, 0x3e, 0x8e, 0x30, 0x03, 0x92, 0x84, 0x01,
];

#[test]
fn writes_a_png_next_to_a_saved_jpeg_xl_attachment() {
    let directory = std::env::temp_dir().join(format!("mail-sync-jxl-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&directory).unwrap();
    let saved = directory.join("photo.jxl");
    std::fs::write(&saved, TINY_JXL).unwrap();

    let readable = readable_image(&saved).unwrap().unwrap();

    assert_eq!(readable, directory.join("photo.png").to_string_lossy());
    assert!(
        std::fs::read(&readable)
            .unwrap()
            .starts_with(b"\x89PNG\r\n\x1a\n")
    );
    assert_eq!(std::fs::read(&saved).unwrap(), TINY_JXL);
}

#[test]
fn writes_a_png_next_to_a_saved_tiff_scan() {
    let directory = std::env::temp_dir().join(format!("mail-sync-tiff-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&directory).unwrap();
    let saved = directory.join("scan.tif");
    let mut tiff = std::io::Cursor::new(Vec::new());
    tiff::encoder::TiffEncoder::new(&mut tiff)
        .unwrap()
        .write_image::<tiff::encoder::colortype::Gray8>(2, 2, &[0, 80, 160, 255])
        .unwrap();
    std::fs::write(&saved, tiff.into_inner()).unwrap();

    let readable = readable_image(&saved).unwrap().unwrap();

    assert_eq!(readable, directory.join("scan.png").to_string_lossy());
    assert!(
        std::fs::read(&readable)
            .unwrap()
            .starts_with(b"\x89PNG\r\n\x1a\n")
    );
}

#[test]
fn leaves_other_saved_attachments_as_they_are() {
    let saved = std::env::temp_dir().join(format!("mail-sync-pdf-{}.pdf", uuid::Uuid::new_v4()));
    std::fs::write(&saved, b"%PDF-1.7").unwrap();
    assert_eq!(readable_image(&saved).unwrap(), None);
}

#[test]
fn saves_an_attachment_of_a_saved_message() {
    let directory = std::env::temp_dir().join(format!("mail-sync-eml-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&directory).unwrap();
    let saved = directory.join("Original quote.eml");
    std::fs::write(
        &saved,
        "From: a@example.com\r\nSubject: Quote\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=\"i\"\r\n\r\n--i\r\nContent-Type: text/plain\r\n\r\nHi\r\n--i\r\nContent-Type: application/pdf; name=\"quote.pdf\"\r\nContent-Disposition: attachment; filename=\"quote.pdf\"\r\n\r\n%PDF-1.7\r\n--i--\r\n",
    )
    .unwrap();

    let path = save_attachment_from_file(&saved, 0, &directory).unwrap();

    assert!(path.ends_with("/quote.pdf"));
    assert_eq!(std::fs::read(&path).unwrap(), b"%PDF-1.7");
    assert!(matches!(
        save_attachment_from_file(&saved, 5, &directory),
        Err(Error::NotFound)
    ));
}

fn inbox_projects_and_archive(fixture: &Fixture) -> (i64, i64, i64) {
    let remote = |name: &str, role| RemoteMailbox {
        remote_name: name.into(),
        name: name.into(),
        depth: 0,
        role,
        selectable: true,
    };
    fixture
        .engine
        .store
        .replace_mailboxes(
            "alice",
            &[
                remote("INBOX", Some(MailboxRole::Inbox)),
                remote("Projects", None),
                remote("Archive", Some(MailboxRole::Archive)),
            ],
        )
        .unwrap();
    let id = |name: &str| {
        fixture
            .engine
            .store
            .list_mailboxes(Some("alice"))
            .unwrap()
            .into_iter()
            .find(|mailbox| mailbox.name == name)
            .unwrap()
            .id
    };
    (id("INBOX"), id("Projects"), id("Archive"))
}

#[test]
fn showing_a_folder_in_all_inboxes_saves_it_and_syncs_that_folder() {
    let fixture = Fixture::with_accounts(&["alice"]);
    let (_inbox, projects, _archive) = inbox_projects_and_archive(&fixture);
    let (commands, mut received) = mpsc::unbounded_channel();
    fixture.engine.accounts().get_mut("alice").unwrap().commands = commands;
    fixture
        .engine
        .set_mailbox_in_unified(projects, true)
        .unwrap();
    assert!(fixture.engine.store.mailbox(projects).unwrap().in_unified);
    assert!(matches!(
        received.try_recv(),
        Ok(Command::SyncAddedFolder { mailbox_id }) if mailbox_id == projects
    ));
    fixture
        .engine
        .set_mailbox_in_unified(projects, false)
        .unwrap();
    assert!(!fixture.engine.store.mailbox(projects).unwrap().in_unified);
    assert!(received.try_recv().is_err());
    let inbox = fixture.id(MailboxRole::Inbox);
    assert!(matches!(
        fixture.engine.set_mailbox_in_unified(inbox, true),
        Err(Error::InvalidInput(_))
    ));
    assert!(received.try_recv().is_err());
}

fn deliver_in_conversation(
    fixture: &Fixture,
    mailbox_id: i64,
    message_id: &str,
    references: &[&str],
    received_at: i64,
) {
    fixture
        .engine
        .store
        .insert_messages(
            "alice",
            mailbox_id,
            &[FetchedMessage {
                uid: received_at as u32,
                flags: Flags::default(),
                internal_date: Some(received_at),
                size: 1,
                headers: ParsedHeaders {
                    message_id: Some(message_id.into()),
                    references: references
                        .iter()
                        .map(|reference| reference.to_string())
                        .collect(),
                    subject: Some(message_id.into()),
                    from: vec![Address {
                        name: None,
                        email: "bob@example.org".into(),
                    }],
                    ..ParsedHeaders::default()
                },
            }],
        )
        .unwrap();
}

fn conversation_split_between_inbox_and_projects() -> (Fixture, i64, i64, i64) {
    let fixture = Fixture::with_accounts(&["alice"]);
    let (inbox, projects, _archive) = inbox_projects_and_archive(&fixture);
    fixture
        .engine
        .store
        .set_mailbox_in_unified(projects, true)
        .unwrap();
    deliver_in_conversation(&fixture, inbox, "first@x", &[], 1_000);
    deliver_in_conversation(&fixture, projects, "reply@x", &["first@x"], 2_000);
    for mailbox_id in [inbox, projects] {
        fixture
            .engine
            .store
            .set_mailbox_counts(mailbox_id, 1, 1)
            .unwrap();
    }
    let thread_id = fixture.threads(projects)[0];
    (fixture, inbox, projects, thread_id)
}

fn unread_counts(fixture: &Fixture, mailbox_ids: [i64; 2]) -> [u32; 2] {
    mailbox_ids.map(|mailbox_id| {
        fixture
            .engine
            .store
            .mailbox(mailbox_id)
            .unwrap()
            .unread_count
    })
}

fn unified_unread_counts(fixture: &Fixture) -> Vec<(i64, u32)> {
    fixture
        .engine
        .list_threads(
            ThreadScope::Unified,
            &ThreadFilter::default(),
            None,
            None,
            10,
        )
        .unwrap()
        .threads
        .into_iter()
        .map(|thread| (thread.mailbox_id, thread.unread_count))
        .collect()
}

#[test]
fn reading_a_conversation_from_all_inboxes_reads_its_messages_in_the_inbox_and_the_folders() {
    let (fixture, inbox, projects, thread_id) = conversation_split_between_inbox_and_projects();
    assert_eq!(unified_unread_counts(&fixture), [(projects, 1)]);

    fixture
        .engine
        .set_unified_thread_keywords(projects, thread_id, &[Keyword::Seen], &[])
        .unwrap();

    assert_eq!(unread_counts(&fixture, [inbox, projects]), [0, 0]);
    assert_eq!(unified_unread_counts(&fixture), [(projects, 0)]);
    let email_ids: Vec<i64> = [inbox, projects]
        .into_iter()
        .flat_map(|mailbox_id| {
            fixture
                .engine
                .store
                .thread_email_ids(mailbox_id, thread_id)
                .unwrap()
        })
        .collect();
    assert!(
        fixture
            .engine
            .store
            .unread_inbox_email_ids(&email_ids)
            .unwrap()
            .is_empty()
    );
}

#[test]
fn reading_a_conversation_from_a_folder_reads_only_that_folder() {
    let (fixture, inbox, projects, thread_id) = conversation_split_between_inbox_and_projects();

    fixture
        .engine
        .set_thread_keywords(projects, thread_id, &[Keyword::Seen], &[])
        .unwrap();

    assert_eq!(unread_counts(&fixture, [inbox, projects]), [1, 0]);
}

#[test]
fn a_conversation_flagged_from_all_inboxes_queues_each_of_its_inbox_messages_once() {
    let fixture = Fixture::with_accounts(&["alice"]);
    let (inbox, projects, archive) = inbox_projects_and_archive(&fixture);
    fixture
        .engine
        .store
        .set_mailbox_in_unified(projects, true)
        .unwrap();
    deliver_in_conversation(&fixture, inbox, "first@x", &[], 1_000);
    deliver_in_conversation(&fixture, projects, "first@x", &[], 1_000);
    deliver_in_conversation(&fixture, projects, "reply@x", &["first@x"], 2_000);
    deliver_in_conversation(&fixture, archive, "archived@x", &["first@x"], 3_000);
    let thread_id = fixture.threads(projects)[0];
    let mut expected = fixture
        .engine
        .store
        .thread_email_ids(projects, thread_id)
        .unwrap();
    expected.sort();

    fixture
        .engine
        .set_unified_thread_keywords(inbox, thread_id, &[Keyword::Flagged], &[])
        .unwrap();

    let queued = fixture
        .engine
        .store
        .waiting_operations("alice", "set_keywords")
        .unwrap();
    assert_eq!(queued.len(), 1);
    let Operation::SetKeywords { mut email_ids, .. } =
        serde_json::from_str(&queued[0].payload).unwrap()
    else {
        panic!("not a keyword change");
    };
    email_ids.sort();
    assert_eq!(email_ids, expected);
}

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
        Fixture {
            engine,
            _runtime: runtime,
        }
    }

    fn wait_for_worker(&self) {
        let _ = self._runtime.block_on(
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
            .blocks
            .holds(ServerKind::Imap)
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
        ._runtime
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
        Fixture {
            engine,
            _runtime: runtime,
        }
    }

    fn block(&self, account_id: &str, server: ServerKind, sha256: &str) {
        let stored = self.engine.store.account(account_id).unwrap();
        let host = match server {
            ServerKind::Imap => stored.imap.host,
            ServerKind::Smtp => stored.smtp.host,
        };
        self.engine.accounts()[account_id]
            .blocks
            .hold(untrusted_certificate(server, &host, sha256));
    }

    fn blocked_with(&self, account_id: &str, server: ServerKind) -> Option<String> {
        self.engine.accounts()[account_id]
            .blocks
            .held(server)
            .map(|blocked| blocked.certificate.sha256)
    }

    fn trust(&self, account_id: &str, server: ServerKind, sha256: &str) {
        self._runtime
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
    let held = || fixture.engine.accounts()["alice"].blocks.any();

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
    assert!(!held());
    assert!(untrusted_statuses(&events).is_empty());

    let before_watch = connections(&imap);
    fixture.engine.set_background_watch(true);
    wait_for(|| connections(&imap) >= before_watch + 2);
    std::thread::sleep(Duration::from_millis(300));
    assert!(!held());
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
