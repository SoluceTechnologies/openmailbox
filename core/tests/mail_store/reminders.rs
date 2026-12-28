use mail_model::{
    Address, FetchedMessage, Flags, Keyword, MailboxRole, ParsedHeaders, RemoteMailbox,
    ThreadFilter, ThreadReminder, ThreadScope, ThreadSummary,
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
    threads_in(store, ThreadScope::Unified)
}

fn threads_in(store: &Store, scope: ThreadScope) -> Vec<ThreadSummary> {
    store
        .list_threads(scope, &ThreadFilter::default(), None, None, 10)
        .unwrap()
        .threads
}

fn subjects(store: &Store) -> Vec<String> {
    subjects_in(store, ThreadScope::Unified)
}

fn subjects_in(store: &Store, scope: ThreadScope) -> Vec<String> {
    threads_in(store, scope)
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
        ThreadReminder {
            remind_at: None,
            reminded: false,
            snoozed: false
        }
    );

    store.set_reminder(old.latest.id, 7_000).unwrap();
    assert_eq!(
        store.thread_reminder(inbox, old.thread_id).unwrap(),
        ThreadReminder {
            remind_at: Some(7_000),
            reminded: false,
            snoozed: false
        }
    );

    store.surface_due_reminders(8_000).unwrap();
    store
        .set_keywords(&[old.latest.id], &[], &[Keyword::Seen])
        .unwrap();
    assert_eq!(
        store.thread_reminder(inbox, old.thread_id).unwrap(),
        ThreadReminder {
            remind_at: None,
            reminded: true,
            snoozed: false
        }
    );
    assert_eq!(
        store.thread_reminder(inbox, 999).unwrap(),
        ThreadReminder {
            remind_at: None,
            reminded: false,
            snoozed: false
        }
    );
}

#[test]
fn a_snoozed_thread_leaves_the_inbox_until_it_is_due() {
    let (store, _directory, inbox) = setup();
    let old = thread_with(&store, "Subject 2");

    let (email_id, changed) = store.snooze_thread(inbox, old.thread_id, 7_000).unwrap();

    assert_eq!(email_id, old.latest.id);
    assert_eq!(changed, vec![inbox]);
    assert_eq!(subjects(&store), ["Subject 4", "Subject 3"]);
    assert_eq!(
        subjects_in(&store, ThreadScope::Mailbox(inbox)),
        ["Subject 4", "Subject 3"]
    );
    let snoozed = threads_in(&store, ThreadScope::Snoozed);
    assert_eq!(snoozed.len(), 1);
    assert!(snoozed[0].snoozed);
    assert_eq!(snoozed[0].remind_at, Some(7_000));
    assert!(store.thread_reminder(inbox, old.thread_id).unwrap().snoozed);

    store.surface_due_reminders(8_000).unwrap();

    assert_eq!(subjects(&store), ["Subject 4", "Subject 2", "Subject 3"]);
    assert!(threads_in(&store, ThreadScope::Snoozed).is_empty());
}

#[test]
fn a_reply_brings_a_snoozed_thread_back_and_keeps_its_reminder() {
    let (store, _directory, inbox) = setup();
    let old = thread_with(&store, "Subject 2");
    store.snooze_thread(inbox, old.thread_id, 20_000).unwrap();

    store
        .insert_messages("alice", inbox, &[message(5, "reply@x", &["old@x"], 10_000)])
        .unwrap();

    assert_eq!(subjects(&store), ["Subject 5", "Subject 4", "Subject 3"]);
    let woken = thread_with(&store, "Subject 5");
    assert!(!woken.snoozed);
    assert_eq!(woken.remind_at, Some(20_000));
    assert!(threads_in(&store, ThreadScope::Snoozed).is_empty());
}

#[test]
fn clearing_a_snooze_returns_the_thread_to_its_place() {
    let (store, _directory, inbox) = setup();
    let old = thread_with(&store, "Subject 2");
    store.snooze_thread(inbox, old.thread_id, 7_000).unwrap();

    store.clear_thread_reminders(old.thread_id).unwrap();

    assert_eq!(subjects(&store), ["Subject 4", "Subject 3", "Subject 2"]);
}

#[test]
fn a_thread_kept_by_the_filter_still_leaves_when_snoozed() {
    let (store, _directory, inbox) = setup();
    let old = thread_with(&store, "Subject 2");
    store.snooze_thread(inbox, old.thread_id, 7_000).unwrap();
    let filter = ThreadFilter {
        unread: true,
        keep_thread_ids: vec![old.thread_id],
        ..ThreadFilter::default()
    };

    let page = store
        .list_threads(ThreadScope::Unified, &filter, None, None, 10)
        .unwrap();

    assert!(page.threads.is_empty());
}

#[test]
fn snoozing_a_thread_missing_from_the_mailbox_fails() {
    let (store, _directory, inbox) = setup();
    assert!(store.snooze_thread(inbox, 999, 7_000).is_err());
    assert!(store.pending_reminders().unwrap().is_empty());
}
