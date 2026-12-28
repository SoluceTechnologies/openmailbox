use std::sync::Arc;
use std::time::{Duration, Instant};

use mail_model::{
    AccountConfig, Address, Category, Draft, Keyword, MailboxRole, OutgoingAttachment, Security,
    ServerConfig, ServerEndpoint, ThreadFilter, ThreadScope, ThreadSummary,
};
use mail_sync::{Destination, Engine};

fn endpoint(port: u16) -> ServerEndpoint {
    ServerEndpoint {
        host: "localhost".into(),
        port,
        security: Security::Tls,
        trusted_certificate: None,
    }
}

fn bob() -> Address {
    Address {
        name: Some("Bob".into()),
        email: "bob@example.com".into(),
    }
}

fn draft(
    account_id: &str,
    subject: String,
    body_text: &str,
    in_reply_to_email_id: Option<i64>,
) -> Draft {
    Draft {
        account_id: account_id.into(),
        to: vec![bob()],
        cc: vec![],
        bcc: vec![],
        subject,
        body_text: body_text.into(),
        body_html: None,
        in_reply_to_email_id,
        draft_email_id: None,
        attachments: vec![],
        from: None,
        calendar: None,
    }
}

async fn server_subjects() -> Vec<String> {
    server_subjects_in("INBOX").await
}

async fn server_subjects_in(mailbox: &str) -> Vec<String> {
    let mut connection = proto_imap::connect(
        &endpoint(3993),
        "bob@example.com",
        &mail_model::Credential::Password("secret".into()),
    )
    .await
    .unwrap();
    connection.select(mailbox).await.unwrap();
    let uids = connection.search_since(0, &[]).await.unwrap();
    if uids.is_empty() {
        return Vec::new();
    }
    connection
        .fetch_summaries(&uids)
        .await
        .unwrap_or_default()
        .iter()
        .filter(|summary| !summary.flags.deleted)
        .filter_map(|summary| mail_mime::parse_summary(&summary.header, &summary.text).subject)
        .collect()
}

async fn ensure_mailboxes() {
    let mut connection = proto_imap::connect(
        &endpoint(3993),
        "bob@example.com",
        &mail_model::Credential::Password("secret".into()),
    )
    .await
    .unwrap();
    let mailboxes = connection.list_mailboxes().await.unwrap();
    for (name, role) in [
        ("Sent", MailboxRole::Sent),
        ("Drafts", MailboxRole::Drafts),
        ("Trash", MailboxRole::Trash),
        ("Junk", MailboxRole::Junk),
    ] {
        if !mailboxes.iter().any(|mailbox| mailbox.role == Some(role)) {
            let _ = connection.create_mailbox(name).await;
        }
    }
}

async fn wait_on_server(mailbox: &str, token: &str, present: bool) {
    let started = Instant::now();
    while server_subjects_in(mailbox)
        .await
        .iter()
        .any(|subject| subject.contains(token))
        != present
    {
        assert!(
            started.elapsed() < Duration::from_secs(20),
            "{mailbox} did not change on the server"
        );
        tokio::time::sleep(Duration::from_millis(300)).await;
    }
}

async fn eventually<T>(engine: &Engine, mut probe: impl FnMut() -> Option<T>) -> T {
    let started = Instant::now();
    let mut last_sync = Instant::now();
    loop {
        if let Some(value) = probe() {
            return value;
        }
        assert!(
            started.elapsed() < Duration::from_secs(30),
            "condition not reached in time"
        );
        if last_sync.elapsed() > Duration::from_secs(2) {
            engine.sync_now(None);
            last_sync = Instant::now();
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
}

async fn within_30_seconds<T>(mut probe: impl FnMut() -> Option<T>) -> Option<T> {
    let started = Instant::now();
    while started.elapsed() < Duration::from_secs(30) {
        if let Some(value) = probe() {
            return Some(value);
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
    None
}

fn thread_with(engine: &Engine, token: &str) -> Option<ThreadSummary> {
    engine
        .list_threads(
            ThreadScope::Unified,
            &ThreadFilter::default(),
            None,
            None,
            100,
        )
        .unwrap()
        .threads
        .into_iter()
        .find(|thread| {
            thread
                .latest
                .subject
                .as_deref()
                .is_some_and(|subject| subject.contains(token))
        })
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires tools/mail-server/mail-server.sh and the test-ca feature"]
async fn sends_syncs_reads_and_acts_on_a_real_server() {
    ensure_mailboxes().await;
    let directory =
        std::env::temp_dir().join(format!("openmailbox-greenmail-{}", uuid::Uuid::new_v4()));
    let engine = Engine::open(&directory, tokio::runtime::Handle::current()).unwrap();
    engine.set_event_sink(Arc::new(|_| {}));
    engine.on_foreground();
    let account = engine
        .add_account(
            AccountConfig {
                email: "bob@example.com".into(),
                display_name: "Bob".into(),
                username: "bob@example.com".into(),
                smtp_username: None,
                imap: endpoint(3993),
                smtp: endpoint(3465),
            },
            "secret".into(),
            None,
        )
        .await
        .unwrap();

    let token = uuid::Uuid::new_v4().simple().to_string();
    engine
        .send(draft(
            &account.id,
            format!("Hello {token}"),
            "Premier message",
            None,
        ))
        .unwrap();
    let thread = eventually(&engine, || thread_with(&engine, &token)).await;
    assert_eq!(thread.latest.preview.as_deref(), Some("Premier message"));
    let first = engine
        .thread_emails(thread.thread_id, Some(thread.mailbox_id))
        .unwrap()
        .remove(0);
    let body = engine.body(first.id).await.unwrap();
    assert!(body.text.contains("Premier message"));

    engine
        .send(draft(
            &account.id,
            format!("Re: Hello {token}"),
            "Réponse",
            Some(first.id),
        ))
        .unwrap();
    let thread = eventually(&engine, || {
        thread_with(&engine, &token)
            .filter(|thread| thread.message_count == 2 && thread.unread_count == 0)
    })
    .await;

    engine
        .set_thread_keywords(thread.mailbox_id, thread.thread_id, &[], &[Keyword::Seen])
        .unwrap();
    tokio::time::sleep(Duration::from_secs(1)).await;
    engine.sync_now(None);
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert_eq!(
        thread_with(&engine, &token).unwrap().unread_count,
        2,
        "the read copy in Sent was marked unread too"
    );

    engine
        .set_thread_keywords(thread.mailbox_id, thread.thread_id, &[Keyword::Seen], &[])
        .unwrap();
    tokio::time::sleep(Duration::from_secs(1)).await;
    engine.sync_now(None);
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert_eq!(
        thread_with(&engine, &token).unwrap().unread_count,
        0,
        "seen flags reached the server"
    );

    engine
        .move_thread(
            thread.mailbox_id,
            thread.thread_id,
            Destination::Trash,
            Duration::ZERO,
        )
        .unwrap();
    assert!(thread_with(&engine, &token).is_none());
    let started = Instant::now();
    while server_subjects()
        .await
        .iter()
        .any(|subject| subject.contains(&token))
    {
        assert!(
            started.elapsed() < Duration::from_secs(15),
            "deletion did not reach the server"
        );
        tokio::time::sleep(Duration::from_millis(300)).await;
    }
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires tools/mail-server/mail-server.sh and the test-ca feature"]
async fn deleting_an_unopened_thread_removes_it_from_the_server() {
    let directory =
        std::env::temp_dir().join(format!("openmailbox-greenmail-{}", uuid::Uuid::new_v4()));
    let engine = Engine::open(&directory, tokio::runtime::Handle::current()).unwrap();
    engine.set_event_sink(Arc::new(|_| {}));
    engine.on_foreground();
    let account = engine
        .add_account(
            AccountConfig {
                email: "bob@example.com".into(),
                display_name: "Bob".into(),
                username: "bob@example.com".into(),
                smtp_username: None,
                imap: endpoint(3993),
                smtp: endpoint(3465),
            },
            "secret".into(),
            None,
        )
        .await
        .unwrap();
    let token = uuid::Uuid::new_v4().simple().to_string();
    engine
        .send(draft(&account.id, format!("Delete {token}"), "Body", None))
        .unwrap();
    let thread = eventually(&engine, || thread_with(&engine, &token)).await;
    tokio::time::sleep(Duration::from_secs(4)).await;

    engine
        .move_thread(
            thread.mailbox_id,
            thread.thread_id,
            Destination::Trash,
            Duration::ZERO,
        )
        .unwrap();
    let started = Instant::now();
    while server_subjects()
        .await
        .iter()
        .any(|subject| subject.contains(&token))
    {
        assert!(
            started.elapsed() < Duration::from_secs(15),
            "deletion did not reach the server"
        );
        tokio::time::sleep(Duration::from_millis(300)).await;
    }
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires tools/mail-server/mail-server.sh and the test-ca feature"]
async fn moves_a_thread_out_of_the_trash_and_back_to_the_inbox() {
    ensure_mailboxes().await;
    let directory =
        std::env::temp_dir().join(format!("openmailbox-greenmail-{}", uuid::Uuid::new_v4()));
    let engine = Engine::open(&directory, tokio::runtime::Handle::current()).unwrap();
    engine.set_event_sink(Arc::new(|_| {}));
    engine.on_foreground();
    let account = engine
        .add_account(
            AccountConfig {
                email: "bob@example.com".into(),
                display_name: "Bob".into(),
                username: "bob@example.com".into(),
                smtp_username: None,
                imap: endpoint(3993),
                smtp: endpoint(3465),
            },
            "secret".into(),
            None,
        )
        .await
        .unwrap();
    let token = uuid::Uuid::new_v4().simple().to_string();
    engine
        .send(draft(&account.id, format!("Restore {token}"), "Body", None))
        .unwrap();
    let thread = eventually(&engine, || thread_with(&engine, &token)).await;
    tokio::time::sleep(Duration::from_secs(4)).await;

    let relocation = engine
        .move_thread(
            thread.mailbox_id,
            thread.thread_id,
            Destination::Trash,
            Duration::ZERO,
        )
        .unwrap();
    let trash = relocation
        .target_mailbox_id
        .expect("bob has a Trash folder");
    wait_on_server("Trash", &token, true).await;
    engine.open_mailbox(trash).unwrap();
    tokio::time::sleep(Duration::from_secs(4)).await;

    engine
        .move_thread(trash, thread.thread_id, Destination::Inbox, Duration::ZERO)
        .unwrap();
    wait_on_server("INBOX", &token, true).await;
    wait_on_server("Trash", &token, false).await;

    let junk = engine
        .move_thread(
            thread.mailbox_id,
            thread.thread_id,
            Destination::Junk,
            Duration::ZERO,
        )
        .unwrap()
        .target_mailbox_id
        .expect("bob has a Junk folder");
    wait_on_server("Junk", &token, true).await;
    engine.open_mailbox(junk).unwrap();
    tokio::time::sleep(Duration::from_secs(4)).await;
    engine
        .move_thread(junk, thread.thread_id, Destination::Inbox, Duration::ZERO)
        .unwrap();
    wait_on_server("INBOX", &token, true).await;
    wait_on_server("Junk", &token, false).await;
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires tools/mail-server/mail-server.sh and the test-ca feature"]
async fn a_thread_waiting_to_be_trashed_stays_out_of_the_inbox_when_it_syncs() {
    ensure_mailboxes().await;
    let directory =
        std::env::temp_dir().join(format!("openmailbox-greenmail-{}", uuid::Uuid::new_v4()));
    let engine = Engine::open(&directory, tokio::runtime::Handle::current()).unwrap();
    engine.set_event_sink(Arc::new(|_| {}));
    engine.on_foreground();
    let account = engine
        .add_account(
            AccountConfig {
                email: "bob@example.com".into(),
                display_name: "Bob".into(),
                username: "bob@example.com".into(),
                smtp_username: None,
                imap: endpoint(3993),
                smtp: endpoint(3465),
            },
            "secret".into(),
            None,
        )
        .await
        .unwrap();
    let token = uuid::Uuid::new_v4().simple().to_string();
    engine
        .send(draft(&account.id, format!("Hold {token}"), "Body", None))
        .unwrap();
    let thread = eventually(&engine, || thread_with(&engine, &token)).await;
    tokio::time::sleep(Duration::from_secs(4)).await;

    engine
        .move_thread(
            thread.mailbox_id,
            thread.thread_id,
            Destination::Trash,
            Duration::from_secs(60),
        )
        .unwrap();
    assert!(thread_with(&engine, &token).is_none());
    engine.sync_now(None);
    tokio::time::sleep(Duration::from_secs(5)).await;

    assert!(
        thread_with(&engine, &token).is_none(),
        "the held thread came back into the inbox"
    );
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires tools/mail-server/mail-server.sh and the test-ca feature"]
async fn sends_an_attachment_that_arrives_intact() {
    ensure_mailboxes().await;
    let directory =
        std::env::temp_dir().join(format!("openmailbox-greenmail-{}", uuid::Uuid::new_v4()));
    let engine = Engine::open(&directory, tokio::runtime::Handle::current()).unwrap();
    engine.set_event_sink(Arc::new(|_| {}));
    engine.on_foreground();
    let account = engine
        .add_account(
            AccountConfig {
                email: "bob@example.com".into(),
                display_name: "Bob".into(),
                username: "bob@example.com".into(),
                smtp_username: None,
                imap: endpoint(3993),
                smtp: endpoint(3465),
            },
            "secret".into(),
            None,
        )
        .await
        .unwrap();
    let file = directory.join("relevé.pdf");
    let content: Vec<u8> = (0..300_000u32).map(|index| (index % 251) as u8).collect();
    std::fs::write(&file, &content).unwrap();
    let token = uuid::Uuid::new_v4().simple().to_string();
    let mut message = draft(
        &account.id,
        format!("Attachment {token}"),
        "Ci-joint.",
        None,
    );
    message.attachments = vec![OutgoingAttachment {
        path: file.to_string_lossy().into_owned(),
        filename: "relevé.pdf".into(),
        mime_type: "application/pdf".into(),
    }];
    engine.send(message).unwrap();

    let thread = eventually(&engine, || thread_with(&engine, &token)).await;
    assert!(thread.has_attachment);
    let body = engine.body(thread.latest.id).await.unwrap();
    assert_eq!(body.attachments.len(), 1);
    assert_eq!(body.attachments[0].filename, "relevé.pdf");
    assert_eq!(body.attachments[0].size, content.len() as u64);
    let saved = engine
        .save_attachment(
            thread.latest.id,
            body.attachments[0].index,
            directory.join("saved"),
        )
        .await
        .unwrap();
    assert_eq!(std::fs::read(&saved).unwrap(), content);
    let tampered = vec![0xFF; content.len()];
    std::fs::write(&saved, &tampered).unwrap();
    let sibling = std::path::Path::new(&saved).with_extension("png");
    std::fs::write(&sibling, b"converted").unwrap();
    let again = engine
        .save_attachment(
            thread.latest.id,
            body.attachments[0].index,
            directory.join("saved"),
        )
        .await
        .unwrap();
    assert_eq!(again, saved);
    assert_eq!(std::fs::read(&again).unwrap(), tampered);
    assert_eq!(std::fs::read(&sibling).unwrap(), b"converted");
    std::fs::write(&again, b"").unwrap();
    let healed = engine
        .save_attachment(
            thread.latest.id,
            body.attachments[0].index,
            directory.join("saved"),
        )
        .await
        .unwrap();
    assert_eq!(std::fs::read(healed).unwrap(), content);
    let stale = std::time::SystemTime::now() - std::time::Duration::from_secs(2 * 24 * 60 * 60);
    std::fs::File::options()
        .write(true)
        .open(&again)
        .unwrap()
        .set_modified(stale)
        .unwrap();
    let refreshed = engine
        .save_attachment(
            thread.latest.id,
            body.attachments[0].index,
            directory.join("saved"),
        )
        .await
        .unwrap();
    assert_eq!(std::fs::read(refreshed).unwrap(), content);
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires tools/mail-server/mail-server.sh and the test-ca feature"]
async fn saves_the_raw_source_of_a_message() {
    ensure_mailboxes().await;
    let directory =
        std::env::temp_dir().join(format!("openmailbox-greenmail-{}", uuid::Uuid::new_v4()));
    let engine = Engine::open(&directory, tokio::runtime::Handle::current()).unwrap();
    engine.set_event_sink(Arc::new(|_| {}));
    engine.on_foreground();
    let account = engine
        .add_account(
            AccountConfig {
                email: "bob@example.com".into(),
                display_name: "Bob".into(),
                username: "bob@example.com".into(),
                smtp_username: None,
                imap: endpoint(3993),
                smtp: endpoint(3465),
            },
            "secret".into(),
            None,
        )
        .await
        .unwrap();
    let token = uuid::Uuid::new_v4().simple().to_string();
    engine
        .send(draft(
            &account.id,
            format!("Source {token}"),
            "Bonjour.",
            None,
        ))
        .unwrap();

    let thread = eventually(&engine, || thread_with(&engine, &token)).await;
    let saved = engine
        .save_source(thread.latest.id, directory.join("saved"))
        .await
        .unwrap();
    assert!(saved.ends_with(&format!("/Source {token}.txt")));
    let source = std::fs::read_to_string(saved).unwrap();
    assert!(source.contains(&format!("Subject: Source {token}\r\n")));
    assert!(source.contains("Bonjour."));
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires tools/mail-server/mail-server.sh and the test-ca feature"]
async fn unsubscribes_from_a_list_by_mail() {
    ensure_mailboxes().await;
    let token = uuid::Uuid::new_v4().simple().to_string();
    let newsletter = format!(
        "From: news@lists.example\r\nTo: bob@example.com\r\nSubject: Newsletter {token}\r\n\
         Message-ID: <{token}@lists.example>\r\n\
         List-Unsubscribe: <mailto:bob@example.com?subject=Leave%20{token}>\r\n\
         Content-Type: text/plain\r\n\r\nNews of the week.\r\n"
    );
    let mut connection = proto_imap::connect(
        &endpoint(3993),
        "bob@example.com",
        &mail_model::Credential::Password("secret".into()),
    )
    .await
    .unwrap();
    connection
        .append("INBOX", newsletter.as_bytes())
        .await
        .unwrap();

    let directory =
        std::env::temp_dir().join(format!("openmailbox-greenmail-{}", uuid::Uuid::new_v4()));
    let engine = Engine::open(&directory, tokio::runtime::Handle::current()).unwrap();
    engine.set_event_sink(Arc::new(|_| {}));
    engine.on_foreground();
    engine
        .add_account(
            AccountConfig {
                email: "bob@example.com".into(),
                display_name: "Bob".into(),
                username: "bob@example.com".into(),
                smtp_username: None,
                imap: endpoint(3993),
                smtp: endpoint(3465),
            },
            "secret".into(),
            None,
        )
        .await
        .unwrap();
    let thread = eventually(&engine, || {
        thread_with(&engine, &format!("Newsletter {token}"))
    })
    .await;
    let body = engine.body(thread.latest.id).await.unwrap();
    assert!(body.unsubscribe.is_some());

    assert_eq!(
        engine.unsubscribe(thread.latest.id).unwrap(),
        mail_model::UnsubscribeOutcome::Done
    );
    wait_on_server("INBOX", &format!("Leave {token}"), true).await;
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires tools/mail-server/mail-server.sh and the test-ca feature"]
async fn background_idle_announces_new_mail() {
    ensure_mailboxes().await;
    let directory =
        std::env::temp_dir().join(format!("openmailbox-greenmail-{}", uuid::Uuid::new_v4()));
    let engine = Engine::open(&directory, tokio::runtime::Handle::current()).unwrap();
    let (sender, mut receiver) = tokio::sync::mpsc::unbounded_channel();
    engine.set_event_sink(Arc::new(move |event| {
        let _ = sender.send(event);
    }));
    engine.on_foreground();
    let account = engine
        .add_account(
            AccountConfig {
                email: "bob@example.com".into(),
                display_name: "Bob".into(),
                username: "bob@example.com".into(),
                smtp_username: None,
                imap: endpoint(3993),
                smtp: endpoint(3465),
            },
            "secret".into(),
            None,
        )
        .await
        .unwrap();
    tokio::time::sleep(Duration::from_secs(3)).await;
    engine.set_background_watch(true);
    engine.on_background();
    engine
        .check_new_mail(Duration::from_secs(20))
        .await
        .unwrap();
    tokio::time::sleep(Duration::from_secs(2)).await;

    let token = uuid::Uuid::new_v4().simple().to_string();
    let raw = format!(
        "From: alice@example.com\r\nTo: bob@example.com\r\nSubject: Pushed {token}\r\n\
         Message-ID: <{token}@example.com>\r\nContent-Type: text/plain\r\n\r\nHello Bob.\r\n"
    );
    proto_smtp::send(
        &endpoint(3465),
        "alice@example.com",
        &mail_model::Credential::Password("secret".into()),
        "alice@example.com",
        &["bob@example.com".into()],
        raw.as_bytes(),
    )
    .await
    .unwrap();

    tokio::time::timeout(Duration::from_secs(20), async {
        while let Some(event) = receiver.recv().await {
            if event
                == (mail_model::CoreEvent::NewMail {
                    account_id: account.id.clone(),
                })
            {
                return;
            }
        }
    })
    .await
    .expect("no NewMail announced");

    let pushed = |found: Vec<mail_model::NewMessage>| {
        found
            .into_iter()
            .filter(|message| {
                message
                    .email
                    .subject
                    .as_deref()
                    .is_some_and(|subject| subject.contains(&token))
            })
            .count()
    };
    assert_eq!(
        pushed(
            engine
                .check_new_mail(Duration::from_secs(20))
                .await
                .unwrap()
        ),
        1
    );
    assert_eq!(
        pushed(
            engine
                .check_new_mail(Duration::from_secs(20))
                .await
                .unwrap()
        ),
        0
    );
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires tools/mail-server/mail-server.sh and the test-ca feature"]
async fn a_refreshed_idle_watch_still_announces_new_mail() {
    ensure_mailboxes().await;
    let directory =
        std::env::temp_dir().join(format!("openmailbox-greenmail-{}", uuid::Uuid::new_v4()));
    let engine = Engine::open(&directory, tokio::runtime::Handle::current()).unwrap();
    let (sender, mut receiver) = tokio::sync::mpsc::unbounded_channel();
    engine.set_event_sink(Arc::new(move |event| {
        let _ = sender.send(event);
    }));
    engine.on_foreground();
    let account = engine
        .add_account(
            AccountConfig {
                email: "bob@example.com".into(),
                display_name: "Bob".into(),
                username: "bob@example.com".into(),
                smtp_username: None,
                imap: endpoint(3993),
                smtp: endpoint(3465),
            },
            "secret".into(),
            None,
        )
        .await
        .unwrap();
    tokio::time::sleep(Duration::from_secs(3)).await;
    engine.set_background_watch(true);
    engine.on_background();
    engine
        .check_new_mail(Duration::from_secs(20))
        .await
        .unwrap();
    tokio::time::sleep(Duration::from_secs(2)).await;
    engine
        .check_new_mail(Duration::from_secs(20))
        .await
        .unwrap();
    tokio::time::sleep(Duration::from_secs(1)).await;

    let token = uuid::Uuid::new_v4().simple().to_string();
    let raw = format!(
        "From: alice@example.com\r\nTo: bob@example.com\r\nSubject: Refreshed {token}\r\n\
         Message-ID: <{token}@example.com>\r\nContent-Type: text/plain\r\n\r\nHello Bob.\r\n"
    );
    proto_smtp::send(
        &endpoint(3465),
        "alice@example.com",
        &mail_model::Credential::Password("secret".into()),
        "alice@example.com",
        &["bob@example.com".into()],
        raw.as_bytes(),
    )
    .await
    .unwrap();

    tokio::time::timeout(Duration::from_secs(20), async {
        while let Some(event) = receiver.recv().await {
            if event
                == (mail_model::CoreEvent::NewMail {
                    account_id: account.id.clone(),
                })
            {
                return;
            }
        }
    })
    .await
    .expect("no NewMail announced");

    let pushed = |found: Vec<mail_model::NewMessage>| {
        found
            .into_iter()
            .filter(|message| {
                message
                    .email
                    .subject
                    .as_deref()
                    .is_some_and(|subject| subject.contains(&token))
            })
            .count()
    };
    assert_eq!(
        pushed(
            engine
                .check_new_mail(Duration::from_secs(20))
                .await
                .unwrap()
        ),
        1
    );
    assert_eq!(
        pushed(
            engine
                .check_new_mail(Duration::from_secs(20))
                .await
                .unwrap()
        ),
        0
    );
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires tools/mail-server/mail-server.sh and the test-ca feature"]
async fn background_idle_announces_mail_once_the_sync_connection_went_stale() {
    ensure_mailboxes().await;
    let directory =
        std::env::temp_dir().join(format!("openmailbox-greenmail-{}", uuid::Uuid::new_v4()));
    let engine = Engine::open(&directory, tokio::runtime::Handle::current()).unwrap();
    let (sender, mut receiver) = tokio::sync::mpsc::unbounded_channel();
    engine.set_event_sink(Arc::new(move |event| {
        let _ = sender.send(event);
    }));
    engine.on_foreground();
    let account = engine
        .add_account(
            AccountConfig {
                email: "bob@example.com".into(),
                display_name: "Bob".into(),
                username: "bob@example.com".into(),
                smtp_username: None,
                imap: endpoint(3993),
                smtp: endpoint(3465),
            },
            "secret".into(),
            None,
        )
        .await
        .unwrap();
    tokio::time::sleep(Duration::from_secs(3)).await;
    engine.set_background_watch(true);
    engine.on_background();
    engine
        .check_new_mail(Duration::from_secs(20))
        .await
        .unwrap();
    tokio::time::sleep(Duration::from_secs(60)).await;
    while receiver.try_recv().is_ok() {}

    let token = uuid::Uuid::new_v4().simple().to_string();
    let raw = format!(
        "From: alice@example.com\r\nTo: bob@example.com\r\nSubject: Stale {token}\r\n\
         Message-ID: <{token}@example.com>\r\nContent-Type: text/plain\r\n\r\nHello Bob.\r\n"
    );
    proto_smtp::send(
        &endpoint(3465),
        "alice@example.com",
        &mail_model::Credential::Password("secret".into()),
        "alice@example.com",
        &["bob@example.com".into()],
        raw.as_bytes(),
    )
    .await
    .unwrap();

    tokio::time::timeout(Duration::from_secs(30), async {
        while let Some(event) = receiver.recv().await {
            if event
                == (mail_model::CoreEvent::NewMail {
                    account_id: account.id.clone(),
                })
            {
                return;
            }
        }
    })
    .await
    .expect("no NewMail once the sync connection went stale");
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires tools/mail-server/mail-server.sh and the test-ca feature"]
async fn connecting_the_watch_in_the_foreground_adds_no_sync() {
    ensure_mailboxes().await;
    let directory =
        std::env::temp_dir().join(format!("openmailbox-greenmail-{}", uuid::Uuid::new_v4()));
    let engine = Engine::open(&directory, tokio::runtime::Handle::current()).unwrap();
    let forced_syncs = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let counter = forced_syncs.clone();
    engine.set_event_sink(Arc::new(move |event| {
        if event == mail_model::CoreEvent::AccountsChanged {
            counter.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        }
    }));
    engine.on_foreground();
    engine
        .add_account(
            AccountConfig {
                email: "bob@example.com".into(),
                display_name: "Bob".into(),
                username: "bob@example.com".into(),
                smtp_username: None,
                imap: endpoint(3993),
                smtp: endpoint(3465),
            },
            "secret".into(),
            None,
        )
        .await
        .unwrap();
    tokio::time::sleep(Duration::from_secs(4)).await;
    engine.on_background();
    forced_syncs.store(0, std::sync::atomic::Ordering::SeqCst);
    engine.on_foreground();
    tokio::time::sleep(Duration::from_secs(6)).await;

    assert_eq!(forced_syncs.load(std::sync::atomic::Ordering::SeqCst), 0);
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires tools/mail-server/mail-server.sh and the test-ca feature"]
async fn mail_that_arrived_before_the_watch_connected_is_announced() {
    ensure_mailboxes().await;
    let directory =
        std::env::temp_dir().join(format!("openmailbox-greenmail-{}", uuid::Uuid::new_v4()));
    let engine = Engine::open(&directory, tokio::runtime::Handle::current()).unwrap();
    let (sender, mut receiver) = tokio::sync::mpsc::unbounded_channel();
    engine.set_event_sink(Arc::new(move |event| {
        let _ = sender.send(event);
    }));
    engine.on_foreground();
    let account = engine
        .add_account(
            AccountConfig {
                email: "bob@example.com".into(),
                display_name: "Bob".into(),
                username: "bob@example.com".into(),
                smtp_username: None,
                imap: endpoint(3993),
                smtp: endpoint(3465),
            },
            "secret".into(),
            None,
        )
        .await
        .unwrap();
    tokio::time::sleep(Duration::from_secs(3)).await;
    engine.on_background();

    let token = uuid::Uuid::new_v4().simple().to_string();
    let raw = format!(
        "From: alice@example.com\r\nTo: bob@example.com\r\nSubject: Waiting {token}\r\n\
         Message-ID: <{token}@example.com>\r\nContent-Type: text/plain\r\n\r\nHello Bob.\r\n"
    );
    proto_smtp::send(
        &endpoint(3465),
        "alice@example.com",
        &mail_model::Credential::Password("secret".into()),
        "alice@example.com",
        &["bob@example.com".into()],
        raw.as_bytes(),
    )
    .await
    .unwrap();
    wait_on_server("INBOX", &token, true).await;
    while receiver.try_recv().is_ok() {}

    engine.set_background_watch(true);

    tokio::time::timeout(Duration::from_secs(20), async {
        while let Some(event) = receiver.recv().await {
            if event
                == (mail_model::CoreEvent::NewMail {
                    account_id: account.id.clone(),
                })
            {
                return;
            }
        }
    })
    .await
    .expect("mail waiting on the server was not announced");
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires tools/mail-server/mail-server.sh and the test-ca feature"]
async fn background_check_reports_new_mail() {
    ensure_mailboxes().await;
    let directory =
        std::env::temp_dir().join(format!("openmailbox-greenmail-{}", uuid::Uuid::new_v4()));
    let engine = Engine::open(&directory, tokio::runtime::Handle::current()).unwrap();
    engine.set_event_sink(Arc::new(|_| {}));
    engine.on_foreground();
    let added_at = mail_model::now_millis();
    engine
        .add_account(
            AccountConfig {
                email: "bob@example.com".into(),
                display_name: "Bob".into(),
                username: "bob@example.com".into(),
                smtp_username: None,
                imap: endpoint(3993),
                smtp: endpoint(3465),
            },
            "secret".into(),
            None,
        )
        .await
        .unwrap();
    tokio::time::sleep(Duration::from_secs(3)).await;
    engine.on_background();
    let earlier = engine
        .check_new_mail(Duration::from_secs(20))
        .await
        .unwrap();
    assert!(
        earlier
            .iter()
            .all(|message| message.email.received_at >= added_at - 1_000),
        "mail from before the account was added was notified"
    );

    let token = uuid::Uuid::new_v4().simple().to_string();
    let raw = format!(
        "From: alice@example.com\r\nTo: bob@example.com\r\nSubject: Background {token}\r\n\
         Message-ID: <{token}@example.com>\r\nContent-Type: text/plain\r\n\r\nHello Bob.\r\n"
    );
    proto_smtp::send(
        &endpoint(3465),
        "alice@example.com",
        &mail_model::Credential::Password("secret".into()),
        "alice@example.com",
        &["bob@example.com".into()],
        raw.as_bytes(),
    )
    .await
    .unwrap();
    wait_on_server("INBOX", &token, true).await;

    let with_token = |found: Vec<mail_model::NewMessage>| -> Vec<mail_model::NewMessage> {
        found
            .into_iter()
            .filter(|message| {
                message
                    .email
                    .subject
                    .as_deref()
                    .is_some_and(|subject| subject.contains(&token))
            })
            .collect()
    };
    let found = with_token(
        engine
            .check_new_mail(Duration::from_secs(20))
            .await
            .unwrap(),
    );
    assert_eq!(found.len(), 1);
    assert!(!found[0].email.is_seen);
    assert!(
        with_token(
            engine
                .check_new_mail(Duration::from_secs(20))
                .await
                .unwrap()
        )
        .is_empty()
    );

    let mut connection = proto_imap::connect(
        &endpoint(3993),
        "bob@example.com",
        &mail_model::Credential::Password("secret".into()),
    )
    .await
    .unwrap();
    connection.select("INBOX").await.unwrap();
    let uids = connection
        .search_message_id(&format!("{token}@example.com"))
        .await
        .unwrap();
    let flags = connection
        .fetch_flags(&uids[0].to_string(), None)
        .await
        .unwrap();
    assert!(!flags[0].flags.seen);
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires tools/mail-server/mail-server.sh and the test-ca feature"]
async fn classifies_mail_from_the_headers_the_server_sends() {
    let token = uuid::Uuid::new_v4().simple().to_string();
    let cases = [
        (
            "Boutique <contact@shop.example>",
            "Nouvelle collection",
            "X-Mailin-Campaign: 42\r\n",
            Category::Promotions,
        ),
        (
            "Code <gitlab@code.example>",
            "Pipeline passed",
            "X-Auto-Response-Suppress: All\r\n",
            Category::Updates,
        ),
        (
            "Weekly <editor@weekly.example>",
            "Issue 12",
            "List-Unsubscribe: <https://weekly.example/u>\r\nList-Unsubscribe-Post: List-Unsubscribe=One-Click\r\n",
            Category::Updates,
        ),
        (
            "Cloud <billing@cloud.example>",
            "Invoice 2026-118",
            "",
            Category::Transactions,
        ),
        (
            "Accounts <noreply@accounts.example>",
            "Your login code",
            "Auto-Submitted: auto-generated\r\n",
            Category::Primary,
        ),
    ];
    let mut connection = proto_imap::connect(
        &endpoint(3993),
        "bob@example.com",
        &mail_model::Credential::Password("secret".into()),
    )
    .await
    .unwrap();
    for (index, (from, subject, headers, _)) in cases.iter().enumerate() {
        let raw = format!(
            "From: {from}\r\nTo: bob@example.com\r\nSubject: {subject} {token}\r\nMessage-ID: <{index}.{token}@test.example>\r\n\
             {headers}MIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nBonjour\r\n"
        );
        connection.append("INBOX", raw.as_bytes()).await.unwrap();
    }

    let directory =
        std::env::temp_dir().join(format!("openmailbox-greenmail-{}", uuid::Uuid::new_v4()));
    let engine = Engine::open(&directory, tokio::runtime::Handle::current()).unwrap();
    engine.set_event_sink(Arc::new(|_| {}));
    engine.on_foreground();
    engine
        .add_account(
            AccountConfig {
                email: "bob@example.com".into(),
                display_name: "Bob".into(),
                username: "bob@example.com".into(),
                smtp_username: None,
                imap: endpoint(3993),
                smtp: endpoint(3465),
            },
            "secret".into(),
            None,
        )
        .await
        .unwrap();
    for (_, subject, _, category) in &cases {
        let thread = eventually(&engine, || {
            thread_with(&engine, &format!("{subject} {token}"))
        })
        .await;
        assert_eq!(thread.category, *category, "{subject}");
    }

    connection.select("INBOX").await.unwrap();
    let uids = connection.search_since(0, &[]).await.unwrap();
    let appended: Vec<u32> = connection
        .fetch_summaries(&uids)
        .await
        .unwrap()
        .iter()
        .filter(|summary| {
            mail_mime::parse_summary(&summary.header, &summary.text)
                .subject
                .is_some_and(|subject| subject.contains(&token))
        })
        .map(|summary| summary.uid)
        .collect();
    connection.delete_messages(&appended).await.unwrap();
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires tools/mail-server/mail-server.sh and the test-ca feature"]
async fn sends_with_its_own_outgoing_credentials() {
    ensure_mailboxes().await;
    let directory =
        std::env::temp_dir().join(format!("openmailbox-greenmail-{}", uuid::Uuid::new_v4()));
    let engine = Engine::open(&directory, tokio::runtime::Handle::current()).unwrap();
    engine.set_event_sink(Arc::new(|_| {}));
    engine.on_foreground();
    let config = |smtp_username: &str| AccountConfig {
        email: "alice@example.com".into(),
        display_name: "Alice".into(),
        username: "alice@example.com".into(),
        smtp_username: Some(smtp_username.into()),
        imap: endpoint(3993),
        smtp: endpoint(3465),
    };

    for (smtp_username, smtp_secret) in [
        ("bob@example.com", "wrong"),
        ("nobody@example.com", "secret"),
    ] {
        assert!(matches!(
            engine
                .add_account(
                    config(smtp_username),
                    "secret".into(),
                    Some(smtp_secret.into())
                )
                .await,
            Err(mail_model::Error::Auth)
        ));
    }

    let account = engine
        .add_account(
            config("bob@example.com"),
            "secret".into(),
            Some("secret".into()),
        )
        .await
        .unwrap();
    assert_eq!(account.smtp_username.as_deref(), Some("bob@example.com"));
    let token = uuid::Uuid::new_v4().simple().to_string();
    engine
        .send(draft(
            &account.id,
            format!("Relayed {token}"),
            "Via bob",
            None,
        ))
        .unwrap();
    wait_on_server("INBOX", &token, true).await;

    let servers = || ServerConfig {
        imap: endpoint(3993),
        smtp: endpoint(3465),
        username: "alice@example.com".into(),
        smtp_username: Some("bob@example.com".into()),
    };
    assert!(matches!(
        engine
            .update_servers(&account.id, servers(), None, Some("wrong".into()))
            .await,
        Err(mail_model::Error::Auth)
    ));
    engine.unlock_smtp(&account.id, "wrong".into());
    let held = uuid::Uuid::new_v4().simple().to_string();
    engine
        .send(draft(
            &account.id,
            format!("Held {held}"),
            "Waits for bob",
            None,
        ))
        .unwrap();
    tokio::time::sleep(Duration::from_secs(3)).await;
    assert!(
        !server_subjects()
            .await
            .iter()
            .any(|subject| subject.contains(&held))
    );
    engine
        .update_servers(&account.id, servers(), None, Some("secret".into()))
        .await
        .unwrap();
    wait_on_server("INBOX", &held, true).await;
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires tools/mail-server/mail-server.sh and the test-ca feature"]
async fn updates_the_servers_of_an_account_only_once_they_sign_in() {
    ensure_mailboxes().await;
    let directory =
        std::env::temp_dir().join(format!("openmailbox-greenmail-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&directory).unwrap();
    let account = mail_model::Account {
        id: uuid::Uuid::new_v4().to_string(),
        email: "alice@example.com".into(),
        display_name: "Alice".into(),
        username: "nobody@example.com".into(),
        smtp_username: None,
        imap: endpoint(3993),
        smtp: endpoint(3465),
        color: 0,
        created_at: 0,
        authentication: mail_model::Authentication::Password,
        oauth_server: None,
    };
    mail_store::Store::open(&directory.join("mail.db"))
        .unwrap()
        .insert_account(&account)
        .unwrap();
    let engine = Engine::open(&directory, tokio::runtime::Handle::current()).unwrap();
    engine.set_event_sink(Arc::new(|_| {}));
    engine.on_foreground();
    engine.unlock_account(&account.id, "secret".into());
    let servers = |imap_port: u16, smtp_username: Option<&str>| ServerConfig {
        imap: endpoint(imap_port),
        smtp: endpoint(3465),
        username: "alice@example.com".into(),
        smtp_username: smtp_username.map(Into::into),
    };
    let stored = |engine: &Engine| {
        engine
            .list_accounts()
            .unwrap()
            .into_iter()
            .find(|candidate| candidate.id == account.id)
            .unwrap()
    };

    assert!(
        engine
            .update_servers(&account.id, servers(1, None), None, None)
            .await
            .is_err()
    );
    assert!(matches!(
        engine
            .update_servers(&account.id, servers(3993, None), Some("wrong".into()), None)
            .await,
        Err(mail_model::Error::Auth)
    ));
    assert!(matches!(
        engine
            .update_servers(
                &account.id,
                servers(3993, Some("bob@example.com")),
                None,
                Some("wrong".into())
            )
            .await,
        Err(mail_model::Error::Auth)
    ));
    assert_eq!(stored(&engine).username, "nobody@example.com");
    assert_eq!(stored(&engine).smtp_username, None);

    engine
        .update_servers(
            &account.id,
            servers(3993, Some("bob@example.com")),
            None,
            Some("secret".into()),
        )
        .await
        .unwrap();
    assert_eq!(stored(&engine).username, "alice@example.com");
    assert_eq!(
        stored(&engine).smtp_username.as_deref(),
        Some("bob@example.com")
    );

    let token = uuid::Uuid::new_v4().simple().to_string();
    engine
        .send(draft(
            &account.id,
            format!("Moved {token}"),
            "Sent after new server settings",
            None,
        ))
        .unwrap();
    wait_on_server("INBOX", &token, true).await;

    engine
        .update_servers(&account.id, servers(3993, None), None, Some("wrong".into()))
        .await
        .unwrap();
    assert_eq!(stored(&engine).smtp_username, None);
    let shared = uuid::Uuid::new_v4().simple().to_string();
    engine
        .send(draft(
            &account.id,
            format!("Shared {shared}"),
            "Sent with the incoming sign-in",
            None,
        ))
        .unwrap();
    wait_on_server("INBOX", &shared, true).await;
    std::fs::remove_dir_all(directory).ok();
}

async fn server_drafts_with(token: &str) -> Vec<(String, bool)> {
    let mut connection = proto_imap::connect(
        &endpoint(3993),
        "bob@example.com",
        &mail_model::Credential::Password("secret".into()),
    )
    .await
    .unwrap();
    connection.select("Drafts").await.unwrap();
    let uids = connection.search_since(0, &[]).await.unwrap();
    if uids.is_empty() {
        return Vec::new();
    }
    connection
        .fetch_summaries(&uids)
        .await
        .unwrap_or_default()
        .iter()
        .filter(|summary| !summary.flags.deleted)
        .filter_map(|summary| {
            let subject = mail_mime::parse_summary(&summary.header, &summary.text).subject?;
            subject
                .contains(token)
                .then_some((subject, summary.flags.draft))
        })
        .collect()
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires tools/mail-server/mail-server.sh and the test-ca feature"]
async fn saves_a_draft_and_replaces_it_when_saved_again() {
    ensure_mailboxes().await;
    let directory =
        std::env::temp_dir().join(format!("openmailbox-greenmail-{}", uuid::Uuid::new_v4()));
    let engine = Engine::open(&directory, tokio::runtime::Handle::current()).unwrap();
    engine.set_event_sink(Arc::new(|_| {}));
    engine.on_foreground();
    let account = engine
        .add_account(
            AccountConfig {
                email: "bob@example.com".into(),
                display_name: "Bob".into(),
                username: "bob@example.com".into(),
                smtp_username: None,
                imap: endpoint(3993),
                smtp: endpoint(3465),
            },
            "secret".into(),
            None,
        )
        .await
        .unwrap();
    let drafts = eventually(&engine, || {
        engine
            .list_mailboxes(Some(&account.id))
            .unwrap()
            .into_iter()
            .find(|mailbox| mailbox.role == Some(MailboxRole::Drafts))
    })
    .await;
    let token = uuid::Uuid::new_v4().simple().to_string();
    let mut first = draft(&account.id, format!("Draft {token}"), "First", None);
    first.to.clear();
    engine.save_draft(first).unwrap();
    wait_on_server("Drafts", &token, true).await;
    assert_eq!(
        server_drafts_with(&token).await,
        [(format!("Draft {token}"), true)]
    );

    engine.open_mailbox(drafts.id).unwrap();
    let saved = eventually(&engine, || {
        engine
            .list_threads(
                ThreadScope::Mailbox(drafts.id),
                &ThreadFilter::default(),
                None,
                None,
                100,
            )
            .unwrap()
            .threads
            .into_iter()
            .find(|thread| {
                thread
                    .latest
                    .subject
                    .as_deref()
                    .is_some_and(|subject| subject.contains(&token))
            })
    })
    .await;
    let mut second = draft(&account.id, format!("Draft {token} again"), "Second", None);
    second.draft_email_id = Some(saved.latest.id);
    engine.save_draft(second).unwrap();
    let started = Instant::now();
    while server_drafts_with(&token).await != [(format!("Draft {token} again"), true)] {
        assert!(
            started.elapsed() < Duration::from_secs(20),
            "the draft was not replaced on the server"
        );
        tokio::time::sleep(Duration::from_millis(300)).await;
    }
    let mut connection = proto_imap::connect(
        &endpoint(3993),
        "bob@example.com",
        &mail_model::Credential::Password("secret".into()),
    )
    .await
    .unwrap();
    connection.select("Drafts").await.unwrap();
    let uids = connection.search_since(0, &[]).await.unwrap();
    connection.delete_messages(&uids).await.unwrap();
}

struct Severable {
    port: u16,
    sever: tokio::sync::watch::Sender<u64>,
    refusing: Arc<std::sync::atomic::AtomicBool>,
}

impl Severable {
    async fn start(target: u16) -> Severable {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let (sever, _) = tokio::sync::watch::channel(0u64);
        let watcher = sever.clone();
        let refusing = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let refused = refusing.clone();
        tokio::spawn(async move {
            while let Ok((mut inbound, _)) = listener.accept().await {
                if refused.load(std::sync::atomic::Ordering::SeqCst) {
                    continue;
                }
                let mut severed = watcher.subscribe();
                tokio::spawn(async move {
                    let mut outbound = tokio::net::TcpStream::connect(("127.0.0.1", target))
                        .await
                        .unwrap();
                    tokio::select! {
                        _ = tokio::io::copy_bidirectional(&mut inbound, &mut outbound) => {}
                        _ = severed.changed() => {}
                    }
                });
            }
        });
        Severable {
            port,
            sever,
            refusing,
        }
    }

    fn refuse(&self, refusing: bool) {
        self.refusing
            .store(refusing, std::sync::atomic::Ordering::SeqCst);
        if refusing {
            self.cut();
        }
    }

    fn cut(&self) {
        self.sever.send_modify(|generation| *generation += 1);
    }
}

async fn flagged_on_server(token: &str) -> bool {
    let mut connection = proto_imap::connect(
        &endpoint(3993),
        "bob@example.com",
        &mail_model::Credential::Password("secret".into()),
    )
    .await
    .unwrap();
    connection.select("INBOX").await.unwrap();
    let uids = connection.search_since(0, &[]).await.unwrap();
    connection
        .fetch_summaries(&uids)
        .await
        .unwrap()
        .iter()
        .filter(|summary| {
            mail_mime::parse_summary(&summary.header, &summary.text)
                .subject
                .is_some_and(|subject| subject.contains(token))
        })
        .any(|summary| summary.flags.flagged)
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires tools/mail-server/mail-server.sh and the test-ca feature"]
async fn a_dropped_connection_does_not_fail_the_next_change() {
    ensure_mailboxes().await;
    let proxy = Severable::start(3993).await;
    let directory =
        std::env::temp_dir().join(format!("openmailbox-greenmail-{}", uuid::Uuid::new_v4()));
    let engine = Engine::open(&directory, tokio::runtime::Handle::current()).unwrap();
    let failures = Arc::new(std::sync::Mutex::new(Vec::new()));
    let recorded = failures.clone();
    engine.set_event_sink(Arc::new(move |event| {
        if let mail_model::CoreEvent::SyncState {
            status: mail_model::SyncStatus::Failed { message, .. },
            ..
        } = event
        {
            recorded.lock().unwrap().push(message);
        }
    }));
    engine.on_foreground();
    let account = engine
        .add_account(
            AccountConfig {
                email: "bob@example.com".into(),
                display_name: "Bob".into(),
                username: "bob@example.com".into(),
                smtp_username: None,
                imap: ServerEndpoint {
                    host: "localhost".into(),
                    port: proxy.port,
                    security: Security::Tls,
                    trusted_certificate: None,
                },
                smtp: endpoint(3465),
            },
            "secret".into(),
            None,
        )
        .await
        .unwrap();
    let token = uuid::Uuid::new_v4().simple().to_string();
    engine
        .send(draft(
            &account.id,
            format!("Dropped {token}"),
            "Corps",
            None,
        ))
        .unwrap();
    let thread = eventually(&engine, || thread_with(&engine, &token)).await;
    tokio::time::sleep(Duration::from_secs(2)).await;
    failures.lock().unwrap().clear();

    proxy.cut();
    engine
        .set_thread_keywords(
            thread.mailbox_id,
            thread.thread_id,
            &[Keyword::Flagged],
            &[],
        )
        .unwrap();

    let started = Instant::now();
    while !flagged_on_server(&token).await {
        assert!(
            started.elapsed() < Duration::from_secs(5),
            "the flag waited for a retry instead of reaching the server at once"
        );
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
    assert!(
        failures.lock().unwrap().is_empty(),
        "a dropped connection showed as a failure: {:?}",
        failures.lock().unwrap()
    );
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires tools/mail-server/mail-server.sh and the test-ca feature"]
async fn a_change_that_goes_through_later_clears_the_failure() {
    ensure_mailboxes().await;
    let proxy = Severable::start(3993).await;
    let directory =
        std::env::temp_dir().join(format!("openmailbox-greenmail-{}", uuid::Uuid::new_v4()));
    let engine = Engine::open(&directory, tokio::runtime::Handle::current()).unwrap();
    let statuses = Arc::new(std::sync::Mutex::new(Vec::new()));
    let recorded = statuses.clone();
    engine.set_event_sink(Arc::new(move |event| {
        if let mail_model::CoreEvent::SyncState { status, .. } = event {
            recorded.lock().unwrap().push(status);
        }
    }));
    engine.on_foreground();
    let account = engine
        .add_account(
            AccountConfig {
                email: "bob@example.com".into(),
                display_name: "Bob".into(),
                username: "bob@example.com".into(),
                smtp_username: None,
                imap: ServerEndpoint {
                    host: "localhost".into(),
                    port: proxy.port,
                    security: Security::Tls,
                    trusted_certificate: None,
                },
                smtp: endpoint(3465),
            },
            "secret".into(),
            None,
        )
        .await
        .unwrap();
    let token = uuid::Uuid::new_v4().simple().to_string();
    engine
        .send(draft(&account.id, format!("Later {token}"), "Corps", None))
        .unwrap();
    let thread = eventually(&engine, || thread_with(&engine, &token)).await;
    tokio::time::sleep(Duration::from_secs(2)).await;

    proxy.refuse(true);
    engine
        .set_thread_keywords(
            thread.mailbox_id,
            thread.thread_id,
            &[Keyword::Flagged],
            &[],
        )
        .unwrap();
    let started = Instant::now();
    while !statuses
        .lock()
        .unwrap()
        .iter()
        .any(|status| matches!(status, mail_model::SyncStatus::Failed { .. }))
    {
        assert!(
            started.elapsed() < Duration::from_secs(15),
            "the unreachable server never showed as a failure"
        );
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
    proxy.refuse(false);

    let started = Instant::now();
    while !flagged_on_server(&token).await {
        assert!(
            started.elapsed() < Duration::from_secs(20),
            "the flag never reached the server"
        );
        tokio::time::sleep(Duration::from_millis(300)).await;
    }
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert!(
        matches!(
            statuses.lock().unwrap().last(),
            Some(mail_model::SyncStatus::Idle { .. })
        ),
        "the failure stayed after the change went through: {:?}",
        statuses.lock().unwrap().last()
    );
}

struct Refusing {
    port: u16,
    generation: Arc<std::sync::atomic::AtomicU64>,
    everywhere: Arc<std::sync::atomic::AtomicBool>,
    refused: Arc<std::sync::atomic::AtomicU64>,
}

impl Refusing {
    async fn start(target: u16, verb: &'static str) -> Refusing {
        use std::sync::atomic::Ordering;
        use tokio::io::{AsyncBufReadExt, AsyncWriteExt};
        use tokio_rustls::rustls::pki_types::pem::PemObject;
        use tokio_rustls::rustls::pki_types::{CertificateDer, PrivateKeyDer, ServerName};
        use tokio_rustls::rustls::{ClientConfig, RootCertStore, ServerConfig};

        let certificates = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../tools/mail-server/.certificates");
        let chain: Vec<CertificateDer> =
            CertificateDer::pem_file_iter(certificates.join("server.pem"))
                .unwrap()
                .map(Result::unwrap)
                .collect();
        let key = PrivateKeyDer::from_pem_file(certificates.join("server.key")).unwrap();
        let mut roots = RootCertStore::empty();
        for certificate in CertificateDer::pem_file_iter(certificates.join("ca.pem")).unwrap() {
            roots.add(certificate.unwrap()).unwrap();
        }
        let provider = Arc::new(tokio_rustls::rustls::crypto::ring::default_provider());
        let acceptor = tokio_rustls::TlsAcceptor::from(Arc::new(
            ServerConfig::builder_with_provider(provider.clone())
                .with_safe_default_protocol_versions()
                .unwrap()
                .with_no_client_auth()
                .with_single_cert(chain, key)
                .unwrap(),
        ));
        let connector = tokio_rustls::TlsConnector::from(Arc::new(
            ClientConfig::builder_with_provider(provider)
                .with_safe_default_protocol_versions()
                .unwrap()
                .with_root_certificates(roots)
                .with_no_client_auth(),
        ));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let generation = Arc::new(std::sync::atomic::AtomicU64::new(0));
        let current = generation.clone();
        let everywhere = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let refusing_everywhere = everywhere.clone();
        let refused = Arc::new(std::sync::atomic::AtomicU64::new(0));
        let counted = refused.clone();
        tokio::spawn(async move {
            while let Ok((inbound, _)) = listener.accept().await {
                let opened_in = current.load(Ordering::SeqCst);
                let current = current.clone();
                let refusing_everywhere = refusing_everywhere.clone();
                let counted = counted.clone();
                let acceptor = acceptor.clone();
                let connector = connector.clone();
                tokio::spawn(async move {
                    let Ok(client) = acceptor.accept(inbound).await else {
                        return;
                    };
                    let outbound = tokio::net::TcpStream::connect(("127.0.0.1", target))
                        .await
                        .unwrap();
                    let server = connector
                        .connect(ServerName::try_from("localhost").unwrap(), outbound)
                        .await
                        .unwrap();
                    let (client_read, mut client_write) = tokio::io::split(client);
                    let (mut server_read, mut server_write) = tokio::io::split(server);
                    let commands = async {
                        let mut client_read = tokio::io::BufReader::new(client_read);
                        let mut line = Vec::new();
                        while client_read.read_until(b'\n', &mut line).await.unwrap_or(0) > 0 {
                            let text = String::from_utf8_lossy(&line).into_owned();
                            let mut words = text.split(' ');
                            let tag = words.next().unwrap_or_default();
                            let refusable =
                                words.take(2).any(|word| word.eq_ignore_ascii_case(verb));
                            if refusable
                                && (refusing_everywhere.load(Ordering::SeqCst)
                                    || current.load(Ordering::SeqCst) > opened_in)
                            {
                                line = format!("{tag} SELECT \"Unavailable\"\r\n").into_bytes();
                                counted.fetch_add(1, Ordering::SeqCst);
                            }
                            if server_write.write_all(&line).await.is_err()
                                || server_write.flush().await.is_err()
                            {
                                return;
                            }
                            line.clear();
                        }
                    };
                    tokio::select! {
                        () = commands => {}
                        _ = tokio::io::copy(&mut server_read, &mut client_write) => {}
                    }
                });
            }
        });
        Refusing {
            port,
            generation,
            everywhere,
            refused,
        }
    }

    fn refuse_on_open_connections(&self) {
        self.generation
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    }

    fn refuse_everywhere(&self, refusing: bool) {
        self.everywhere
            .store(refusing, std::sync::atomic::Ordering::SeqCst);
    }
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires tools/mail-server/mail-server.sh and the test-ca feature"]
async fn a_connection_the_server_keeps_refusing_is_replaced_within_the_same_sync() {
    ensure_mailboxes().await;
    let proxy = Refusing::start(3993, "SELECT").await;
    let directory =
        std::env::temp_dir().join(format!("openmailbox-greenmail-{}", uuid::Uuid::new_v4()));
    let engine = Engine::open(&directory, tokio::runtime::Handle::current()).unwrap();
    let statuses = Arc::new(std::sync::Mutex::new(Vec::new()));
    let recorded = statuses.clone();
    engine.set_event_sink(Arc::new(move |event| {
        if let mail_model::CoreEvent::SyncState { status, .. } = event {
            recorded.lock().unwrap().push(status);
        }
    }));
    engine.on_foreground();
    engine
        .add_account(
            AccountConfig {
                email: "bob@example.com".into(),
                display_name: "Bob".into(),
                username: "bob@example.com".into(),
                smtp_username: None,
                imap: ServerEndpoint {
                    host: "localhost".into(),
                    port: proxy.port,
                    security: Security::Tls,
                    trusted_certificate: None,
                },
                smtp: endpoint(3465),
            },
            "secret".into(),
            None,
        )
        .await
        .unwrap();
    let started = Instant::now();
    while !statuses
        .lock()
        .unwrap()
        .iter()
        .any(|status| matches!(status, mail_model::SyncStatus::Idle { .. }))
    {
        assert!(
            started.elapsed() < Duration::from_secs(30),
            "the first sync never finished"
        );
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
    tokio::time::sleep(Duration::from_secs(2)).await;
    statuses.lock().unwrap().clear();

    proxy.refuse_on_open_connections();
    let token = uuid::Uuid::new_v4().simple().to_string();
    let mut connection = proto_imap::connect(
        &endpoint(3993),
        "bob@example.com",
        &mail_model::Credential::Password("secret".into()),
    )
    .await
    .unwrap();
    connection
        .append(
            "INBOX",
            format!(
                "From: alice@example.com\r\nTo: bob@example.com\r\nSubject: Refused {token}\r\n\
                 Message-ID: <{token}@example.com>\r\nContent-Type: text/plain\r\n\r\nHello Bob.\r\n"
            )
            .as_bytes(),
        )
        .await
        .unwrap();
    connection.logout().await;
    engine.sync_now(None);

    let started = Instant::now();
    while thread_with(&engine, &token).is_none() {
        assert!(
            started.elapsed() < Duration::from_secs(15),
            "the new message never arrived: {:?}",
            statuses.lock().unwrap()
        );
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
    let failures: Vec<_> = statuses
        .lock()
        .unwrap()
        .iter()
        .filter(|status| matches!(status, mail_model::SyncStatus::Failed { .. }))
        .cloned()
        .collect();
    assert!(
        failures.is_empty(),
        "the refused connection showed as a failure: {failures:?}"
    );
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires tools/mail-server/mail-server.sh and the test-ca feature"]
async fn a_flag_change_the_server_refuses_is_sent_again() {
    ensure_mailboxes().await;
    let proxy = Refusing::start(3993, "STORE").await;
    let directory =
        std::env::temp_dir().join(format!("openmailbox-greenmail-{}", uuid::Uuid::new_v4()));
    let engine = Engine::open(&directory, tokio::runtime::Handle::current()).unwrap();
    let failures = Arc::new(std::sync::Mutex::new(Vec::new()));
    let recorded = failures.clone();
    engine.set_event_sink(Arc::new(move |event| {
        if let mail_model::CoreEvent::OpFailed { message, .. } = event {
            recorded.lock().unwrap().push(message);
        }
    }));
    engine.on_foreground();
    let account = engine
        .add_account(
            AccountConfig {
                email: "bob@example.com".into(),
                display_name: "Bob".into(),
                username: "bob@example.com".into(),
                smtp_username: None,
                imap: ServerEndpoint {
                    host: "localhost".into(),
                    port: proxy.port,
                    security: Security::Tls,
                    trusted_certificate: None,
                },
                smtp: endpoint(3465),
            },
            "secret".into(),
            None,
        )
        .await
        .unwrap();
    let token = uuid::Uuid::new_v4().simple().to_string();
    engine
        .send(draft(
            &account.id,
            format!("Refused {token}"),
            "Corps",
            None,
        ))
        .unwrap();
    let thread = eventually(&engine, || thread_with(&engine, &token)).await;
    tokio::time::sleep(Duration::from_secs(2)).await;

    proxy.refuse_on_open_connections();
    engine
        .set_thread_keywords(
            thread.mailbox_id,
            thread.thread_id,
            &[Keyword::Flagged],
            &[],
        )
        .unwrap();

    let started = Instant::now();
    while !flagged_on_server(&token).await {
        assert!(
            failures.lock().unwrap().is_empty(),
            "the refused flag change was given up: {:?}",
            failures.lock().unwrap()
        );
        assert!(
            started.elapsed() < Duration::from_secs(20),
            "the refused flag change was never sent again: refused {} times, failures {:?}",
            proxy.refused.load(std::sync::atomic::Ordering::SeqCst),
            failures.lock().unwrap()
        );
        tokio::time::sleep(Duration::from_millis(300)).await;
    }
    assert!(
        proxy.refused.load(std::sync::atomic::Ordering::SeqCst) > 0,
        "the server never refused the flag change"
    );
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires tools/mail-server/mail-server.sh and the test-ca feature"]
async fn a_server_refusing_flag_changes_sees_one_per_backoff() {
    ensure_mailboxes().await;
    let proxy = Refusing::start(3993, "STORE").await;
    let directory =
        std::env::temp_dir().join(format!("openmailbox-greenmail-{}", uuid::Uuid::new_v4()));
    let engine = Engine::open(&directory, tokio::runtime::Handle::current()).unwrap();
    let failures = Arc::new(std::sync::Mutex::new(Vec::new()));
    let recorded = failures.clone();
    engine.set_event_sink(Arc::new(move |event| {
        if let mail_model::CoreEvent::OpFailed { message, .. } = event {
            recorded.lock().unwrap().push(message);
        }
    }));
    engine.on_foreground();
    let account = engine
        .add_account(
            AccountConfig {
                email: "bob@example.com".into(),
                display_name: "Bob".into(),
                username: "bob@example.com".into(),
                smtp_username: None,
                imap: ServerEndpoint {
                    host: "localhost".into(),
                    port: proxy.port,
                    security: Security::Tls,
                    trusted_certificate: None,
                },
                smtp: endpoint(3465),
            },
            "secret".into(),
            None,
        )
        .await
        .unwrap();
    let tokens: Vec<String> = (0..3)
        .map(|_| uuid::Uuid::new_v4().simple().to_string())
        .collect();
    for token in &tokens {
        engine
            .send(draft(
                &account.id,
                format!("Throttled {token}"),
                "Corps",
                None,
            ))
            .unwrap();
    }
    let mut threads = Vec::new();
    for token in &tokens {
        threads.push(eventually(&engine, || thread_with(&engine, token)).await);
    }
    tokio::time::sleep(Duration::from_secs(2)).await;

    proxy.refuse_everywhere(true);
    for thread in &threads {
        engine
            .set_thread_keywords(
                thread.mailbox_id,
                thread.thread_id,
                &[Keyword::Flagged],
                &[],
            )
            .unwrap();
    }
    tokio::time::sleep(Duration::from_secs(1)).await;
    let refused_within_the_first_backoff = proxy.refused.load(std::sync::atomic::Ordering::SeqCst);
    proxy.refuse_everywhere(false);

    assert_eq!(
        refused_within_the_first_backoff, 1,
        "the queue kept sending flag changes to a server that refuses them"
    );
    for token in &tokens {
        let started = Instant::now();
        while !flagged_on_server(token).await {
            assert!(
                started.elapsed() < Duration::from_secs(20),
                "a flag change never reached the server: {:?}",
                failures.lock().unwrap()
            );
            tokio::time::sleep(Duration::from_millis(300)).await;
        }
    }
    assert!(
        failures.lock().unwrap().is_empty(),
        "a refused flag change was given up: {:?}",
        failures.lock().unwrap()
    );
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires tools/mail-server/mail-server.sh and the test-ca feature"]
async fn a_folder_shown_in_all_inboxes_syncs_into_the_unified_list() {
    let folder = format!("Unified{}", uuid::Uuid::new_v4().simple());
    let token = uuid::Uuid::new_v4().simple().to_string();
    let outcome = tokio::spawn(folder_shown_in_all_inboxes(folder.clone(), token.clone())).await;
    let mut connection = proto_imap::connect(
        &endpoint(3993),
        "alice@example.com",
        &mail_model::Credential::Password("secret".into()),
    )
    .await
    .unwrap();
    let _ = connection.delete_mailbox(&folder).await;
    connection.select("INBOX").await.unwrap();
    let uids = connection.search_since(0, &[]).await.unwrap();
    if !uids.is_empty() {
        let leftovers: Vec<u32> = connection
            .fetch_summaries(&uids)
            .await
            .unwrap_or_default()
            .iter()
            .filter(|summary| {
                mail_mime::parse_summary(&summary.header, &summary.text)
                    .subject
                    .is_some_and(|subject| subject.contains(&token))
            })
            .map(|summary| summary.uid)
            .collect();
        if !leftovers.is_empty() {
            connection.delete_messages(&leftovers).await.unwrap();
        }
    }
    if let Err(error) = outcome {
        std::panic::resume_unwind(error.into_panic());
    }
}

async fn folder_shown_in_all_inboxes(folder: String, token: String) {
    let mut connection = proto_imap::connect(
        &endpoint(3993),
        "alice@example.com",
        &mail_model::Credential::Password("secret".into()),
    )
    .await
    .unwrap();
    connection.create_mailbox(&folder).await.unwrap();
    let raw = format!(
        "From: bob@example.com\r\nTo: alice@example.com\r\nSubject: Folder {token}\r\nMessage-ID: <{token}@example.com>\r\nDate: Thu, 01 Jan 2026 10:00:00 +0000\r\n\r\nBody\r\n"
    );
    connection.append("INBOX", raw.as_bytes()).await.unwrap();
    connection.append(&folder, raw.as_bytes()).await.unwrap();
    let reply = raw.replace(&format!("Message-ID: <{token}@example.com>"), &format!("Message-ID: <r{token}@example.com>\r\nIn-Reply-To: <{token}@example.com>\r\nReferences: <{token}@example.com>"));
    connection.append(&folder, reply.as_bytes()).await.unwrap();
    let folder_only = raw
        .replace(
            &format!("Subject: Folder {token}"),
            &format!("Subject: Only {token}"),
        )
        .replace(
            &format!("Message-ID: <{token}@"),
            &format!("Message-ID: <only{token}@"),
        );
    connection
        .append(&folder, folder_only.as_bytes())
        .await
        .unwrap();

    let directory =
        std::env::temp_dir().join(format!("openmailbox-greenmail-{}", uuid::Uuid::new_v4()));
    let engine = Engine::open(&directory, tokio::runtime::Handle::current()).unwrap();
    let statuses = Arc::new(std::sync::Mutex::new(Vec::new()));
    let sink = statuses.clone();
    engine.set_event_sink(Arc::new(move |event| {
        if let mail_model::CoreEvent::SyncState { status, .. } = event {
            sink.lock().unwrap().push(status);
        }
    }));
    engine.on_foreground();
    let account = engine
        .add_account(
            AccountConfig {
                email: "alice@example.com".into(),
                display_name: "Alice".into(),
                username: "alice@example.com".into(),
                smtp_username: None,
                imap: endpoint(3993),
                smtp: endpoint(3465),
            },
            "secret".into(),
            None,
        )
        .await
        .unwrap();
    let mailbox = within_30_seconds(|| {
        engine
            .list_mailboxes(Some(&account.id))
            .unwrap()
            .into_iter()
            .find(|mailbox| mailbox.name == folder)
    })
    .await
    .expect("the folder list was never fetched");
    engine.set_mailbox_in_unified(mailbox.id, true).unwrap();
    assert!(
        within_30_seconds(|| thread_with(&engine, &format!("Only {token}")))
            .await
            .is_some(),
        "the folder never reached the unified list: {:?}",
        statuses.lock().unwrap().last()
    );
    let second = uuid::Uuid::new_v4().simple().to_string();
    let raw = format!(
        "From: bob@example.com\r\nTo: alice@example.com\r\nSubject: Folder {second}\r\nMessage-ID: <{second}@example.com>\r\nDate: Thu, 01 Jan 2026 11:00:00 +0000\r\n\r\nBody\r\n"
    );
    let mut connection = proto_imap::connect(
        &endpoint(3993),
        "alice@example.com",
        &mail_model::Credential::Password("secret".into()),
    )
    .await
    .unwrap();
    connection.append(&folder, raw.as_bytes()).await.unwrap();
    engine
        .check_new_mail(Duration::from_secs(20))
        .await
        .unwrap();
    assert!(
        thread_with(&engine, &second).is_some(),
        "{:?}",
        statuses.lock().unwrap()
    );
    assert!(
        !statuses
            .lock()
            .unwrap()
            .iter()
            .any(|status| matches!(status, mail_model::SyncStatus::Failed { .. })),
        "{:?}",
        statuses.lock().unwrap()
    );
}

type ImapStream = tokio::io::BufReader<tokio_rustls::client::TlsStream<tokio::net::TcpStream>>;

async fn expect_line(stream: &mut ImapStream, prefix: &str) {
    use tokio::io::AsyncBufReadExt;
    loop {
        let mut line = String::new();
        assert!(
            stream.read_line(&mut line).await.unwrap() > 0,
            "the server closed the connection"
        );
        if line.starts_with(prefix) {
            return;
        }
        let tag = prefix.split(' ').next().unwrap_or_default();
        assert!(
            !line.starts_with(&format!("{tag} ")),
            "the server answered {line}"
        );
    }
}

async fn append_received_in_2020(mailbox: &str, raw: &str) {
    append_with(mailbox, "(\\Seen) \"15-Mar-2020 10:00:00 +0000\"", raw).await;
}

async fn append_with(mailbox: &str, attributes: &str, raw: &str) {
    use tokio::io::AsyncWriteExt;
    let tcp = tokio::net::TcpStream::connect(("localhost", 3993))
        .await
        .unwrap();
    let server_name = tokio_rustls::rustls::pki_types::ServerName::try_from("localhost").unwrap();
    let tls = tokio_rustls::TlsConnector::from(mail_tls::client_config())
        .connect(server_name, tcp)
        .await
        .unwrap();
    let mut stream = tokio::io::BufReader::new(tls);
    expect_line(&mut stream, "* OK").await;
    stream
        .write_all(b"a LOGIN bob@example.com secret\r\n")
        .await
        .unwrap();
    expect_line(&mut stream, "a OK").await;
    let command = format!("b APPEND \"{mailbox}\" {attributes} {{{}}}\r\n", raw.len());
    stream.write_all(command.as_bytes()).await.unwrap();
    expect_line(&mut stream, "+").await;
    stream.write_all(raw.as_bytes()).await.unwrap();
    stream.write_all(b"\r\n").await.unwrap();
    expect_line(&mut stream, "b OK").await;
    stream.write_all(b"c LOGOUT\r\n").await.unwrap();
}

fn raw_message(subject: &str, message_id: &str) -> String {
    format!(
        "From: Alice <alice@example.com>\r\nTo: Bob <bob@example.com>\r\nSubject: {subject}\r\n\
         Date: Sun, 15 Mar 2020 10:00:00 +0000\r\nMessage-ID: <{message_id}>\r\n\
         Content-Type: text/plain; charset=utf-8\r\n\r\nBody\r\n"
    )
}

async fn bob_connection() -> proto_imap::ImapConnection {
    proto_imap::connect(
        &endpoint(3993),
        "bob@example.com",
        &mail_model::Credential::Password("secret".into()),
    )
    .await
    .unwrap()
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires tools/mail-server/mail-server.sh and the test-ca feature"]
async fn a_message_moved_into_a_folder_stays_there_when_older_than_the_folder_window() {
    let token = uuid::Uuid::new_v4().simple().to_string();
    let source_name = format!("Old-{token}");
    let destination_name = format!("Recent-{token}");
    let old_subject = format!("Old {token}");
    let recent_subject = format!("Recent {token}");
    let mut connection = bob_connection().await;
    connection.create_mailbox(&source_name).await.unwrap();
    connection.create_mailbox(&destination_name).await.unwrap();
    connection
        .append(
            &destination_name,
            raw_message(&recent_subject, &format!("recent-{token}@example.com")).as_bytes(),
        )
        .await
        .unwrap();
    connection.logout().await;
    append_received_in_2020(
        &source_name,
        &raw_message(&old_subject, &format!("old-{token}@example.com")),
    )
    .await;

    let directory =
        std::env::temp_dir().join(format!("openmailbox-greenmail-{}", uuid::Uuid::new_v4()));
    let engine = Engine::open(&directory, tokio::runtime::Handle::current()).unwrap();
    engine.set_event_sink(Arc::new(|_| {}));
    engine.on_foreground();
    let account = engine
        .add_account(
            AccountConfig {
                email: "bob@example.com".into(),
                display_name: "Bob".into(),
                username: "bob@example.com".into(),
                smtp_username: None,
                imap: endpoint(3993),
                smtp: endpoint(3465),
            },
            "secret".into(),
            None,
        )
        .await
        .unwrap();
    let mailbox_named = |name: &str| {
        engine
            .list_mailboxes(Some(&account.id))
            .unwrap()
            .into_iter()
            .find(|mailbox| mailbox.remote_name == name)
    };
    let thread_in = |mailbox_id: i64, subject: &str| {
        engine
            .list_threads(
                ThreadScope::Mailbox(mailbox_id),
                &ThreadFilter::default(),
                None,
                None,
                100,
            )
            .unwrap()
            .threads
            .into_iter()
            .find(|thread| thread.latest.subject.as_deref() == Some(subject))
    };
    let source = eventually(&engine, || mailbox_named(&source_name)).await;
    let destination = eventually(&engine, || mailbox_named(&destination_name)).await;
    engine.open_mailbox(source.id).unwrap();
    engine.open_mailbox(destination.id).unwrap();
    let thread = eventually(&engine, || thread_in(source.id, &old_subject)).await;
    eventually(&engine, || thread_in(destination.id, &recent_subject)).await;

    engine
        .move_thread(
            source.id,
            thread.thread_id,
            Destination::Mailbox(destination.id),
            Duration::ZERO,
        )
        .unwrap();
    assert!(thread_in(destination.id, &old_subject).is_some());
    wait_on_server(&destination_name, &old_subject, true).await;
    for _ in 0..3 {
        tokio::time::sleep(Duration::from_secs(3)).await;
        engine.sync_now(Some(&account.id));
    }
    tokio::time::sleep(Duration::from_secs(3)).await;
    let kept = thread_in(destination.id, &old_subject);

    let mut connection = bob_connection().await;
    connection.delete_mailbox(&source_name).await.unwrap();
    connection.delete_mailbox(&destination_name).await.unwrap();
    connection.logout().await;
    assert!(
        kept.is_some(),
        "the moved message left the folder it was moved to"
    );
}

async fn bob_on_server() -> proto_imap::ImapConnection {
    proto_imap::connect(
        &endpoint(3993),
        "bob@example.com",
        &mail_model::Credential::Password("secret".into()),
    )
    .await
    .unwrap()
}

fn unread_message(subject: &str) -> String {
    format!(
        "From: alice@example.com\r\nTo: bob@example.com\r\nSubject: {subject}\r\nMessage-ID: <{}@example.com>\r\n\r\nBody\r\n",
        uuid::Uuid::new_v4()
    )
}

struct OpenedFolder {
    engine: Arc<Engine>,
    mailbox_id: i64,
}

impl OpenedFolder {
    async fn open(name: &str, imap_port: u16) -> OpenedFolder {
        let directory =
            std::env::temp_dir().join(format!("openmailbox-greenmail-{}", uuid::Uuid::new_v4()));
        let engine = Engine::open(&directory, tokio::runtime::Handle::current()).unwrap();
        engine.set_event_sink(Arc::new(|_| {}));
        engine.on_foreground();
        engine
            .add_account(
                AccountConfig {
                    email: "bob@example.com".into(),
                    display_name: "Bob".into(),
                    username: "bob@example.com".into(),
                    smtp_username: None,
                    imap: endpoint(imap_port),
                    smtp: endpoint(3465),
                },
                "secret".into(),
                None,
            )
            .await
            .unwrap();
        let mailbox_id = eventually(&engine, || {
            engine
                .list_mailboxes(None)
                .unwrap()
                .into_iter()
                .find(|mailbox| mailbox.remote_name == name)
                .map(|mailbox| mailbox.id)
        })
        .await;
        engine.open_mailbox(mailbox_id).unwrap();
        OpenedFolder { engine, mailbox_id }
    }

    fn unread(&self) -> u32 {
        self.engine
            .list_mailboxes(None)
            .unwrap()
            .into_iter()
            .find(|mailbox| mailbox.id == self.mailbox_id)
            .unwrap()
            .unread_count
    }

    fn threads(&self) -> Vec<ThreadSummary> {
        self.engine
            .list_threads(
                ThreadScope::Mailbox(self.mailbox_id),
                &ThreadFilter::default(),
                None,
                None,
                10,
            )
            .unwrap()
            .threads
    }

    async fn shows(&self, threads: usize, unread: u32) {
        eventually(&self.engine, || {
            (self.threads().len() == threads && self.unread() == unread).then_some(())
        })
        .await;
    }
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires tools/mail-server/mail-server.sh and the test-ca feature"]
async fn mail_marked_deleted_is_not_counted_unread() {
    ensure_mailboxes().await;
    let name = format!("Unread-{}", uuid::Uuid::new_v4().simple());
    let mut connection = bob_on_server().await;
    connection.create_mailbox(&name).await.unwrap();
    append_with(&name, "(\\Deleted)", &unread_message("Marked deleted")).await;
    append_with(&name, "()", &unread_message("First")).await;

    let folder = OpenedFolder::open(&name, 3993).await;
    folder.shows(1, 1).await;

    append_with(&name, "()", &unread_message("Second")).await;
    folder.shows(2, 2).await;

    let read = folder.threads()[0].thread_id;
    folder
        .engine
        .set_thread_keywords(folder.mailbox_id, read, &[Keyword::Seen], &[])
        .unwrap();
    assert_eq!(folder.unread(), 1);
    tokio::time::sleep(Duration::from_secs(2)).await;
    folder.engine.sync_now(None);
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert_eq!(folder.unread(), 1);
    connection.delete_mailbox(&name).await.unwrap();
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires tools/mail-server/mail-server.sh and the test-ca feature"]
async fn mail_another_client_marks_deleted_leaves_the_list_and_the_unread_count() {
    ensure_mailboxes().await;
    let name = format!("Unread-{}", uuid::Uuid::new_v4().simple());
    let mut connection = bob_on_server().await;
    connection.create_mailbox(&name).await.unwrap();
    append_with(&name, "()", &unread_message("Kept")).await;
    append_with(&name, "()", &unread_message("Deleted elsewhere")).await;
    let folder = OpenedFolder::open(&name, 3993).await;
    folder.shows(2, 2).await;

    connection.select(&name).await.unwrap();
    connection
        .store_flags(&[2], true, &["\\Deleted"])
        .await
        .unwrap();
    folder.shows(1, 1).await;
    connection.delete_mailbox(&name).await.unwrap();
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires tools/mail-server/mail-server.sh and the test-ca feature"]
async fn a_refused_search_keeps_the_unread_count_the_server_announced() {
    ensure_mailboxes().await;
    let name = format!("Unread-{}", uuid::Uuid::new_v4().simple());
    let mut connection = bob_on_server().await;
    connection.create_mailbox(&name).await.unwrap();
    append_with(&name, "()", &unread_message("First")).await;
    append_with(&name, "()", &unread_message("Second")).await;
    let proxy = Refusing::start(3993, "SEARCH").await;
    proxy.refuse_everywhere(true);
    let folder = OpenedFolder::open(&name, proxy.port).await;
    eventually(&folder.engine, || (folder.unread() > 0).then_some(())).await;
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert_eq!(folder.unread(), 2);
    connection.delete_mailbox(&name).await.unwrap();
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires tools/mail-server/mail-server.sh and the test-ca feature"]
async fn a_refused_search_leaves_the_synced_mail_in_place_until_it_is_accepted_again() {
    ensure_mailboxes().await;
    let name = format!("Refused-{}", uuid::Uuid::new_v4().simple());
    let mut connection = bob_on_server().await;
    connection.create_mailbox(&name).await.unwrap();
    append_with(&name, "()", &unread_message("First")).await;
    append_with(&name, "()", &unread_message("Second")).await;
    let proxy = Refusing::start(3993, "SEARCH").await;
    let folder = OpenedFolder::open(&name, proxy.port).await;
    folder.shows(2, 2).await;

    proxy.refuse_everywhere(true);
    append_with(&name, "()", &unread_message("Third")).await;
    folder.engine.sync_now(None);
    tokio::time::sleep(Duration::from_secs(3)).await;
    assert_eq!(folder.threads().len(), 2, "the synced mail was removed");

    proxy.refuse_everywhere(false);
    folder.shows(3, 3).await;
    connection.delete_mailbox(&name).await.unwrap();
}
