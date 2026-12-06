use mail_model::{
    Address, FetchedMessage, Flags, Keyword, MailboxRole, ParsedHeaders, RemoteMailbox,
    ThreadFilter, ThreadScope, ThreadSummary,
};

use crate::Store;
use crate::test_support;

fn message(uid: u32, message_id: &str, references: &[&str], received_at: i64) -> FetchedMessage {
    FetchedMessage {
        uid,
        flags: Flags {
            seen: true,
            ..Flags::default()
        },
        internal_date: Some(received_at),
        size: 100,
        headers: ParsedHeaders {
            message_id: Some(message_id.into()),
            references: references.iter().map(|value| value.to_string()).collect(),
            subject: Some(format!("Subject {uid}")),
            from: vec![Address {
                name: Some("Bob".into()),
                email: "bob@example.com".into(),
            }],
            preview: Some(format!("preview of {message_id}")),
            ..ParsedHeaders::default()
        },
    }
}

fn setup() -> (Store, std::path::PathBuf, i64) {
    let (store, directory) = test_support::store();
    store
        .insert_account(&test_support::account("alice"))
        .unwrap();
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
    let inbox = store
        .mailbox_by_role("alice", MailboxRole::Inbox)
        .unwrap()
        .unwrap()
        .id;
    store
        .insert_messages(
            "alice",
            inbox,
            &[
                message(1, "old@x", &[], 1_000),
                message(2, "old-reply@x", &["old@x"], 2_000),
                message(3, "middle@x", &[], 5_000),
                message(4, "new@x", &[], 9_000),
            ],
        )
        .unwrap();
    (store, directory, inbox)
}

fn threads(store: &Store) -> Vec<ThreadSummary> {
    store
        .list_threads(
            ThreadScope::Unified,
            &ThreadFilter::default(),
            None,
            None,
            10,
        )
        .unwrap()
        .threads
}

fn subjects(store: &Store) -> Vec<String> {
    threads(store)
        .into_iter()
        .map(|thread| thread.latest.subject.unwrap_or_default())
        .collect()
}

fn thread_with(store: &Store, subject: &str) -> ThreadSummary {
    threads(store)
        .into_iter()
        .find(|thread| thread.latest.subject.as_deref() == Some(subject))
        .unwrap()
}

#[test]
fn a_pending_reminder_is_shown_without_moving_the_thread() {
    let (store, _directory, inbox) = setup();
    let old = thread_with(&store, "Subject 2");

    let changed = store.set_reminder(old.latest.id, 7_000).unwrap();

    assert_eq!(changed, vec![inbox]);
    assert_eq!(subjects(&store), ["Subject 4", "Subject 3", "Subject 2"]);
    let old = thread_with(&store, "Subject 2");
    assert_eq!(old.remind_at, Some(7_000));
    assert!(!old.reminded);
    assert_eq!(store.pending_reminders().unwrap(), vec![old.latest.id]);
}

#[test]
fn a_due_reminder_resurfaces_the_thread_with_a_badge_once_unread() {
    let (store, _directory, inbox) = setup();
    let old = thread_with(&store, "Subject 2");
    store.set_reminder(old.latest.id, 7_000).unwrap();

    assert_eq!(
        store.surface_due_reminders(6_999).unwrap(),
        (vec![], vec![])
    );
    let (surfaced, mailboxes) = store.surface_due_reminders(8_000).unwrap();

    assert_eq!(surfaced, vec![old.latest.id]);
    assert_eq!(mailboxes, vec![inbox]);
    assert_eq!(subjects(&store), ["Subject 4", "Subject 2", "Subject 3"]);
    let resurfaced = thread_with(&store, "Subject 2");
    assert_eq!(resurfaced.last_received_at, 7_000);
    assert_eq!(resurfaced.remind_at, None);
    assert!(!resurfaced.reminded);
    assert!(store.pending_reminders().unwrap().is_empty());

    store
        .set_keywords(&surfaced, &[], &[Keyword::Seen])
        .unwrap();
    assert!(thread_with(&store, "Subject 2").reminded);

    store
        .set_keywords(&surfaced, &[Keyword::Seen], &[])
        .unwrap();
    let read = thread_with(&store, "Subject 2");
    assert!(!read.reminded);
    assert_eq!(read.last_received_at, 7_000);
}

#[test]
fn surfacing_twice_changes_nothing() {
    let (store, _directory, _) = setup();
    let old = thread_with(&store, "Subject 2");
    store.set_reminder(old.latest.id, 7_000).unwrap();
    store.surface_due_reminders(8_000).unwrap();

    assert_eq!(
        store.surface_due_reminders(20_000).unwrap(),
        (vec![], vec![])
    );
    assert_eq!(thread_with(&store, "Subject 2").last_received_at, 7_000);
}

#[test]
fn the_latest_message_stays_the_thread_preview_after_a_reminder() {
    let (store, _directory, _) = setup();
    let old = thread_with(&store, "Subject 2");
    let root = store.thread_emails(old.thread_id, None).unwrap()[0].id;

    store.set_reminder(root, 7_000).unwrap();
    store.surface_due_reminders(8_000).unwrap();

    let resurfaced = thread_with(&store, "Subject 2");
    assert_eq!(
        resurfaced.latest.preview.as_deref(),
        Some("preview of old-reply@x")
    );
    assert_eq!(resurfaced.message_count, 2);
    assert_eq!(resurfaced.last_received_at, 7_000);
}

#[test]
fn setting_a_reminder_replaces_the_previous_one_of_the_thread() {
    let (store, _directory, _) = setup();
    let old = thread_with(&store, "Subject 2");
    let root = store.thread_emails(old.thread_id, None).unwrap()[0].id;
    store.set_reminder(root, 7_000).unwrap();

    store.set_reminder(old.latest.id, 8_000).unwrap();

    assert_eq!(store.pending_reminders().unwrap(), vec![old.latest.id]);
    assert_eq!(thread_with(&store, "Subject 2").remind_at, Some(8_000));
}

#[test]
fn clearing_a_thread_returns_the_reminded_messages() {
    let (store, _directory, inbox) = setup();
    let old = thread_with(&store, "Subject 2");
    store.set_reminder(old.latest.id, 7_000).unwrap();
    store.surface_due_reminders(8_000).unwrap();

    let (cleared, mailboxes) = store.clear_thread_reminders(old.thread_id).unwrap();

    assert_eq!(cleared, vec![old.latest.id]);
    assert_eq!(mailboxes, vec![inbox]);
    assert_eq!(subjects(&store), ["Subject 4", "Subject 3", "Subject 2"]);
    assert_eq!(thread_with(&store, "Subject 2").remind_at, None);
}

#[test]
fn deleting_the_message_drops_its_reminder() {
    let (store, _directory, inbox) = setup();
    let middle = thread_with(&store, "Subject 3");
    store.set_reminder(middle.latest.id, 7_000).unwrap();

    store.remove_uids(inbox, &[3]).unwrap();

    assert!(store.pending_reminders().unwrap().is_empty());
    assert_eq!(
        store.surface_due_reminders(8_000).unwrap(),
        (vec![], vec![])
    );
}

#[test]
fn the_reader_gets_the_reminder_of_its_thread() {
    let (store, _directory, inbox) = setup();
    let old = thread_with(&store, "Subject 2");
    assert_eq!(
        store.thread_reminder(inbox, old.thread_id).unwrap(),
        (None, false)
    );

    store.set_reminder(old.latest.id, 7_000).unwrap();
    assert_eq!(
        store.thread_reminder(inbox, old.thread_id).unwrap(),
        (Some(7_000), false)
    );

    store.surface_due_reminders(8_000).unwrap();
    store
        .set_keywords(&[old.latest.id], &[], &[Keyword::Seen])
        .unwrap();
    assert_eq!(
        store.thread_reminder(inbox, old.thread_id).unwrap(),
        (None, true)
    );
    assert_eq!(store.thread_reminder(inbox, 999).unwrap(), (None, false));
}
