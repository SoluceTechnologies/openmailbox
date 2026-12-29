use mail_model::{
    Address, Category, FetchedMessage, Flags, Keyword, MailboxRole, ParsedHeaders, RemoteMailbox,
    RenderedBody, SendingSignals, ThreadFilter,
};

use super::*;
use crate::test_support;

fn message(
    uid: u32,
    message_id: &str,
    references: &[&str],
    received_at: i64,
    seen: bool,
) -> FetchedMessage {
    FetchedMessage {
        uid,
        flags: Flags {
            seen,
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

fn setup() -> (Store, std::path::PathBuf, i64, i64) {
    let (store, directory) = test_support::store();
    store
        .insert_account(&test_support::account("alice"))
        .unwrap();
    let mailbox = |name: &str, role| RemoteMailbox {
        remote_name: name.into(),
        name: name.into(),
        depth: 0,
        role: Some(role),
        selectable: true,
    };
    store
        .replace_mailboxes(
            "alice",
            &[
                mailbox("INBOX", MailboxRole::Inbox),
                mailbox("Trash", MailboxRole::Trash),
            ],
        )
        .unwrap();
    let inbox = store
        .mailbox_by_role("alice", MailboxRole::Inbox)
        .unwrap()
        .unwrap()
        .id;
    let trash = store
        .mailbox_by_role("alice", MailboxRole::Trash)
        .unwrap()
        .unwrap()
        .id;
    (store, directory, inbox, trash)
}

#[test]
fn replies_are_grouped_in_one_thread_and_pages_follow_the_cursor() {
    let (store, _directory, inbox, _) = setup();
    store
        .insert_messages(
            "alice",
            inbox,
            &[
                message(1, "root@x", &[], 1_000, true),
                message(2, "reply@x", &["root@x"], 3_000, false),
                message(3, "other@x", &[], 2_000, false),
            ],
        )
        .unwrap();

    let first_page = store
        .list_threads(
            ThreadScope::Unified,
            &ThreadFilter::default(),
            None,
            None,
            1,
        )
        .unwrap();
    assert_eq!(first_page.threads.len(), 1);
    assert_eq!(first_page.threads[0].message_count, 2);
    assert_eq!(first_page.threads[0].unread_count, 1);
    assert_eq!(
        first_page.threads[0].latest.preview.as_deref(),
        Some("preview of reply@x")
    );

    let second_page = store
        .list_threads(
            ThreadScope::Unified,
            &ThreadFilter::default(),
            None,
            first_page.next_cursor.as_deref(),
            1,
        )
        .unwrap();
    assert_eq!(
        second_page.threads[0].latest.subject.as_deref(),
        Some("Subject 3")
    );
    let third_page = store
        .list_threads(
            ThreadScope::Unified,
            &ThreadFilter::default(),
            None,
            second_page.next_cursor.as_deref(),
            1,
        )
        .unwrap();
    assert!(third_page.threads.is_empty());
}

#[test]
fn thread_emails_carry_each_senders_category() {
    let (store, _directory, inbox, _) = setup();
    let mut newsletter = message(1, "news@x", &[], 1_000, false);
    newsletter.headers.signals = SendingSignals {
        bulk: true,
        ..SendingSignals::default()
    };
    newsletter.headers.from = vec![Address {
        name: None,
        email: "deals@brand.example".into(),
    }];
    newsletter.headers.subject = Some("Black Friday: -40%".into());
    let mut reply = message(2, "reply@x", &["news@x"], 2_000, true);
    reply.headers.from = vec![Address {
        name: None,
        email: "alice@example.com".into(),
    }];
    store
        .insert_messages("alice", inbox, &[newsletter, reply])
        .unwrap();

    let threads = store
        .list_threads(
            ThreadScope::Mailbox(inbox),
            &ThreadFilter::default(),
            None,
            None,
            10,
        )
        .unwrap()
        .threads;
    assert_eq!(threads.len(), 1);
    let emails = store.thread_emails(threads[0].thread_id, None).unwrap();
    assert_eq!(emails[0].category, Category::Promotions);
    assert_eq!(emails[1].category, Category::Primary);
}

#[test]
fn thread_emails_carry_the_reply_to_addresses() {
    let (store, _directory, inbox, _) = setup();
    let mut form = message(1, "form@x", &[], 1_000, false);
    form.headers.reply_to = vec![Address {
        name: Some("Visitor".into()),
        email: "visitor@example.org".into(),
    }];
    store
        .insert_messages(
            "alice",
            inbox,
            &[form, message(2, "plain@x", &[], 2_000, false)],
        )
        .unwrap();

    let threads = store
        .list_threads(
            ThreadScope::Mailbox(inbox),
            &ThreadFilter::default(),
            None,
            None,
            10,
        )
        .unwrap()
        .threads;
    assert!(threads[0].latest.reply_to.is_empty());
    let emails = store.thread_emails(threads[1].thread_id, None).unwrap();
    assert_eq!(
        emails[0].reply_to,
        vec![Address {
            name: Some("Visitor".into()),
            email: "visitor@example.org".into(),
        }]
    );
}

#[test]
fn keywords_and_moves_update_thread_aggregates_and_counts() {
    let (store, _directory, inbox, trash) = setup();
    store
        .insert_messages("alice", inbox, &[message(1, "a@x", &[], 1_000, false)])
        .unwrap();
    store.set_mailbox_counts(inbox, 1, 1, 0).unwrap();
    let thread = store
        .list_threads(ThreadScope::Mailbox(inbox), &unread_only(), None, None, 10)
        .unwrap()
        .threads[0]
        .clone();

    store
        .set_keywords(&[thread.latest.id], &[Keyword::Seen], &[])
        .unwrap();
    assert!(
        store
            .list_threads(ThreadScope::Mailbox(inbox), &unread_only(), None, None, 10)
            .unwrap()
            .threads
            .is_empty()
    );
    assert_eq!(store.mailbox(inbox).unwrap().unread_count, 0);

    let sources = store
        .move_emails(&[thread.latest.id], inbox, Some(trash))
        .unwrap();
    assert_eq!(sources[0].uid, Some(1));
    assert!(
        store
            .list_threads(
                ThreadScope::Unified,
                &ThreadFilter::default(),
                None,
                None,
                10
            )
            .unwrap()
            .threads
            .is_empty()
    );
    assert_eq!(
        store
            .list_threads(
                ThreadScope::Mailbox(trash),
                &ThreadFilter::default(),
                None,
                None,
                10
            )
            .unwrap()
            .threads
            .len(),
        1
    );
    assert!(
        store
            .thread_emails(thread.thread_id, None)
            .unwrap()
            .is_empty()
    );
    assert_eq!(
        store
            .thread_emails(thread.thread_id, Some(trash))
            .unwrap()
            .len(),
        1
    );
}

fn replying_to(uid: u32, message_id: &str, parent: &str, received_at: i64) -> FetchedMessage {
    let mut reply = message(uid, message_id, &[], received_at, true);
    reply.headers.in_reply_to = Some(parent.into());
    reply
}

fn conversation_sizes(store: &Store, mailbox_id: i64) -> Vec<u32> {
    store
        .list_threads(
            ThreadScope::Mailbox(mailbox_id),
            &ThreadFilter::default(),
            None,
            None,
            10,
        )
        .unwrap()
        .threads
        .iter()
        .map(|thread| thread.message_count)
        .collect()
}

#[test]
fn a_reply_that_only_names_its_parent_joins_the_conversation_in_any_order() {
    let messages = [
        message(1, "m1@x", &[], 1_000, true),
        message(2, "m2@x", &["m1@x"], 2_000, true),
        replying_to(3, "m3@x", "m2@x", 3_000),
        replying_to(4, "m4@x", "m3@x", 4_000),
    ];
    for order in [
        [0, 1, 2, 3],
        [3, 2, 1, 0],
        [2, 0, 3, 1],
        [3, 0, 1, 2],
        [1, 3, 0, 2],
    ] {
        let (store, _directory, inbox, _) = setup();
        for index in order {
            store
                .insert_messages("alice", inbox, &[messages[index].clone()])
                .unwrap();
        }
        assert_eq!(conversation_sizes(&store, inbox), [4], "{order:?}");
    }
}

#[test]
fn a_conversation_started_by_its_replies_keeps_its_identifier() {
    let (store, _directory, inbox, _) = setup();
    let listed = |store: &Store| {
        store
            .list_threads(
                ThreadScope::Mailbox(inbox),
                &ThreadFilter::default(),
                None,
                None,
                10,
            )
            .unwrap()
            .threads[0]
            .thread_id
    };
    store
        .insert_messages("alice", inbox, &[replying_to(3, "m3@x", "m2@x", 3_000)])
        .unwrap();
    let opened = listed(&store);
    store
        .insert_messages(
            "alice",
            inbox,
            &[message(2, "m2@x", &["m1@x"], 2_000, true)],
        )
        .unwrap();
    assert_eq!(listed(&store), opened);
}

#[test]
fn unrelated_messages_stay_in_their_own_conversations() {
    let (store, _directory, inbox, _) = setup();
    store
        .insert_messages(
            "alice",
            inbox,
            &[
                message(1, "a@x", &[], 1_000, true),
                message(2, "b@x", &[], 2_000, true),
                replying_to(3, "c@x", "unknown@x", 3_000),
            ],
        )
        .unwrap();
    assert_eq!(conversation_sizes(&store, inbox), [1, 1, 1]);
}

#[test]
fn a_reply_that_only_names_its_parent_passes_it_on() {
    let (store, _directory, inbox, _) = setup();
    store
        .insert_messages("alice", inbox, &[replying_to(3, "m3@x", "m2@x", 3_000)])
        .unwrap();
    let email_id = store.search("subj", 10, &[]).unwrap()[0].email.id;
    assert_eq!(store.reply_context(email_id).unwrap().references, ["m2@x"]);
}

#[test]
fn a_listed_thread_counts_the_messages_its_conversation_shows() {
    let (store, _directory, inbox, trash) = setup();
    let mailbox = |name: &str, role| RemoteMailbox {
        remote_name: name.into(),
        name: name.into(),
        depth: 0,
        role: Some(role),
        selectable: true,
    };
    store
        .replace_mailboxes(
            "alice",
            &[
                mailbox("INBOX", MailboxRole::Inbox),
                mailbox("Sent", MailboxRole::Sent),
                mailbox("Trash", MailboxRole::Trash),
            ],
        )
        .unwrap();
    let sent = store
        .mailbox_by_role("alice", MailboxRole::Sent)
        .unwrap()
        .unwrap()
        .id;
    store
        .insert_messages("alice", inbox, &[message(1, "a@x", &[], 1_000, true)])
        .unwrap();
    store
        .insert_messages("alice", sent, &[message(2, "b@x", &["a@x"], 2_000, true)])
        .unwrap();
    store
        .insert_messages("alice", trash, &[message(3, "c@x", &["a@x"], 3_000, true)])
        .unwrap();
    let listed = |scope| {
        store
            .list_threads(scope, &ThreadFilter::default(), None, None, 10)
            .unwrap()
            .threads
            .remove(0)
    };
    let shown = |mailbox_id| {
        let thread = listed(ThreadScope::Mailbox(mailbox_id));
        let conversation = store
            .thread_emails(thread.thread_id, Some(mailbox_id))
            .unwrap();
        (thread.message_count, conversation.len() as u32)
    };

    assert_eq!(shown(inbox), (2, 2));
    assert_eq!(shown(sent), (2, 2));
    assert_eq!(shown(trash), (3, 3));
    assert_eq!(listed(ThreadScope::Unified).message_count, 2);
}

fn mark_read_operation(email_id: i64) -> String {
    format!(r#"{{"kind":"set_keywords","email_ids":[{email_id}],"add":["Seen"],"remove":[]}}"#)
}

fn thread_unread_count(store: &Store, mailbox_id: i64) -> u32 {
    store
        .list_threads(
            ThreadScope::Mailbox(mailbox_id),
            &ThreadFilter::default(),
            None,
            None,
            1,
        )
        .unwrap()
        .threads[0]
        .unread_count
}

#[test]
fn a_read_mark_holds_while_it_is_sent_and_gives_way_once_given_up() {
    let (store, _directory, inbox, _) = setup();
    store
        .insert_messages("alice", inbox, &[message(1, "a@x", &[], 1_000, false)])
        .unwrap();
    let email_id = latest_email_in(&store, inbox);
    store
        .set_keywords(&[email_id], &[Keyword::Seen], &[])
        .unwrap();
    let operation_id = store
        .enqueue_operation(
            "alice",
            "set_keywords",
            &mark_read_operation(email_id),
            &[],
            0,
        )
        .unwrap();
    store.begin_operation(operation_id).unwrap();
    store.update_flags(inbox, &[(1, Flags::default())]).unwrap();
    assert_eq!(thread_unread_count(&store, inbox), 0);

    store
        .fail_operation(operation_id, "NO [UNAVAILABLE] Temporary System Error")
        .unwrap();
    store.update_flags(inbox, &[(1, Flags::default())]).unwrap();
    assert_eq!(thread_unread_count(&store, inbox), 1);
}

#[test]
fn a_read_mark_on_its_way_to_the_server_survives_flag_syncs_until_it_lands() {
    let (store, _directory, inbox, _) = setup();
    store
        .insert_messages("alice", inbox, &[message(1, "a@x", &[], 1_000, false)])
        .unwrap();
    let email_id = latest_email_in(&store, inbox);
    store
        .set_keywords(&[email_id], &[Keyword::Seen], &[])
        .unwrap();
    let operation_id = store
        .enqueue_operation(
            "alice",
            "set_keywords",
            &mark_read_operation(email_id),
            &[],
            0,
        )
        .unwrap();

    store.update_flags(inbox, &[(1, Flags::default())]).unwrap();
    assert_eq!(thread_unread_count(&store, inbox), 0);

    store.complete_operation(operation_id).unwrap();
    store.update_flags(inbox, &[(1, Flags::default())]).unwrap();
    assert_eq!(thread_unread_count(&store, inbox), 1);
}

#[test]
fn a_flag_change_and_its_operation_are_written_together() {
    let (store, _directory, inbox, _) = setup();
    store
        .insert_messages("alice", inbox, &[message(1, "a@x", &[], 1_000, false)])
        .unwrap();
    store.set_mailbox_counts(inbox, 1, 1, 0).unwrap();
    let email_id = latest_email_in(&store, inbox);

    let refused = store.set_keywords_and_enqueue(
        &[email_id],
        &[Keyword::Seen],
        &[],
        "nobody",
        &mark_read_operation(email_id),
        &[],
    );
    assert!(refused.is_err());
    assert_eq!(thread_unread_count(&store, inbox), 1);
    assert_eq!(store.mailbox(inbox).unwrap().unread_count, 1);

    let changed_mailboxes = store
        .set_keywords_and_enqueue(
            &[email_id],
            &[Keyword::Seen],
            &[],
            "alice",
            &mark_read_operation(email_id),
            &[],
        )
        .unwrap();
    assert_eq!(changed_mailboxes, [inbox]);
    assert_eq!(thread_unread_count(&store, inbox), 0);
    assert_eq!(store.mailbox(inbox).unwrap().unread_count, 0);
    assert_eq!(
        store
            .due_operations("alice", i64::MAX)
            .unwrap()
            .into_iter()
            .map(|operation| operation.payload)
            .collect::<Vec<_>>(),
        [mark_read_operation(email_id)]
    );
}

#[test]
fn a_flag_set_on_any_copy_of_a_message_is_kept() {
    let (store, _directory, inbox, trash) = setup();
    store
        .insert_messages("alice", inbox, &[message(1, "self@x", &[], 1_000, false)])
        .unwrap();
    store
        .insert_messages("alice", trash, &[message(9, "self@x", &[], 1_000, true)])
        .unwrap();
    store.update_flags(inbox, &[(1, Flags::default())]).unwrap();
    let unread = |store: &Store| {
        store
            .list_threads(
                ThreadScope::Mailbox(inbox),
                &ThreadFilter::default(),
                None,
                None,
                1,
            )
            .unwrap()
            .threads[0]
            .unread_count
    };
    assert_eq!(unread(&store), 0);

    store.remove_uids(trash, &[9]).unwrap();
    store.update_flags(inbox, &[(1, Flags::default())]).unwrap();
    assert_eq!(unread(&store), 1);
}

#[test]
fn messages_sharing_an_identifier_in_a_mailbox_are_all_kept() {
    let (store, _directory, inbox, _) = setup();
    let direct = message(1, "same@x", &[], 1_000, true);
    let from_a_list = message(2, "same@x", &[], 2_000, false);
    store
        .insert_messages("alice", inbox, &[direct.clone(), from_a_list.clone()])
        .unwrap();
    store
        .insert_messages("alice", inbox, &[from_a_list, direct])
        .unwrap();
    let mut uids = store.local_uids(inbox).unwrap();
    uids.sort_unstable();
    assert_eq!(uids, [1, 2]);
    let page = store
        .list_threads(
            ThreadScope::Mailbox(inbox),
            &ThreadFilter::default(),
            None,
            None,
            10,
        )
        .unwrap();
    assert_eq!(page.threads.len(), 1);
    assert_eq!(page.threads[0].message_count, 2);
    assert_eq!(page.threads[0].unread_count, 1);

    store.remove_uids(inbox, &[2]).unwrap();
    assert_eq!(store.local_uids(inbox).unwrap(), [1]);
}

#[test]
fn copies_of_messages_sharing_an_identifier_pair_up_by_date() {
    let (store, _directory, inbox, trash) = setup();
    store
        .insert_messages(
            "alice",
            inbox,
            &[
                message(1, "same@x", &[], 1_000, true),
                message(2, "same@x", &[], 2_000, true),
            ],
        )
        .unwrap();
    store
        .insert_messages("alice", trash, &[message(9, "same@x", &[], 2_000, true)])
        .unwrap();
    store.remove_uids(inbox, &[2]).unwrap();
    let kept = store.search("subj", 10, &[]).unwrap();
    assert_eq!(kept.len(), 2);
    store.remove_uids(trash, &[9]).unwrap();
    let kept = store.search("subj", 10, &[]).unwrap();
    assert_eq!(kept.len(), 1);
    assert_eq!(kept[0].email.received_at, 1_000);
}

#[test]
fn a_sent_message_also_filed_by_the_server_is_shown_once() {
    let (store, _directory, _, _) = setup();
    let mailbox = |name: &str, role| RemoteMailbox {
        remote_name: name.into(),
        name: name.into(),
        depth: 0,
        role: Some(role),
        selectable: true,
    };
    store
        .replace_mailboxes(
            "alice",
            &[
                mailbox("INBOX", MailboxRole::Inbox),
                mailbox("Sent", MailboxRole::Sent),
            ],
        )
        .unwrap();
    let sent = store
        .mailbox_by_role("alice", MailboxRole::Sent)
        .unwrap()
        .unwrap()
        .id;
    store
        .insert_messages(
            "alice",
            sent,
            &[
                message(1, "mine@x", &[], 1_000, true),
                message(2, "mine@x", &[], 1_500, true),
            ],
        )
        .unwrap();
    assert_eq!(store.local_uids(sent).unwrap().len(), 1);
}

#[test]
fn removed_uids_delete_orphan_emails_and_search_finds_the_rest() {
    let (store, _directory, inbox, _) = setup();
    store
        .insert_messages(
            "alice",
            inbox,
            &[
                message(1, "a@x", &[], 1_000, false),
                message(2, "b@x", &[], 2_000, false),
            ],
        )
        .unwrap();
    store.remove_uids(inbox, &[1]).unwrap();
    assert_eq!(store.local_uids(inbox).unwrap(), vec![2]);
    assert_eq!(store.search("subj", 10, &[]).unwrap().len(), 1);
    assert_eq!(store.search("b@x", 10, &[]).unwrap().len(), 1);
}

#[test]
fn a_mailbox_lists_its_uids_received_before_a_date() {
    let (store, _directory, inbox, _) = setup();
    store
        .insert_messages(
            "alice",
            inbox,
            &[
                message(1, "a@x", &[], 1_000, false),
                message(2, "b@x", &[], 2_000, false),
                message(3, "c@x", &[], 3_000, false),
            ],
        )
        .unwrap();
    let mut uids = store.local_uids_received_before(inbox, 3_000).unwrap();
    uids.sort_unstable();
    assert_eq!(uids, vec![1, 2]);
}

#[test]
fn a_message_moved_in_and_not_yet_on_the_server_is_listed_by_its_message_id() {
    let (store, _directory, inbox, trash) = setup();
    store
        .insert_messages(
            "alice",
            inbox,
            &[
                message(1, "a@x", &[], 1_000, false),
                message(2, "b@x", &[], 2_000, false),
            ],
        )
        .unwrap();
    store
        .insert_messages("alice", trash, &[message(5, "c@x", &[], 3_000, false)])
        .unwrap();
    let email_id = store
        .list_threads(
            ThreadScope::Mailbox(inbox),
            &ThreadFilter::default(),
            None,
            None,
            10,
        )
        .unwrap()
        .threads
        .into_iter()
        .find(|thread| thread.latest.subject.as_deref() == Some("Subject 1"))
        .unwrap()
        .latest
        .id;
    store.move_emails(&[email_id], inbox, Some(trash)).unwrap();
    assert_eq!(store.unconfirmed_message_ids(trash).unwrap(), vec!["a@x"]);
    assert!(store.unconfirmed_message_ids(inbox).unwrap().is_empty());
    store
        .insert_messages("alice", trash, &[message(6, "a@x", &[], 1_000, false)])
        .unwrap();
    assert!(store.unconfirmed_message_ids(trash).unwrap().is_empty());
}

#[test]
fn search_keeps_to_the_mailboxes_asked_and_says_where_each_hit_is() {
    let (store, _directory, inbox, trash) = setup();
    store
        .insert_messages("alice", inbox, &[message(1, "a@x", &[], 1_000, false)])
        .unwrap();
    store
        .insert_messages("alice", trash, &[message(2, "b@x", &[], 2_000, false)])
        .unwrap();

    let everywhere = store.search("subj", 10, &[]).unwrap();
    assert_eq!(everywhere.len(), 2);
    assert_eq!(everywhere[0].mailbox_id, trash);

    let in_inbox = store.search("subj", 10, &[inbox]).unwrap();
    assert_eq!(in_inbox.len(), 1);
    assert_eq!(in_inbox[0].mailbox_id, inbox);
}

#[test]
fn search_finds_words_inside_text_written_without_spaces() {
    let (store, _directory, inbox, _) = setup();
    let with = |uid: u32, subject: &str, name: &str, preview: &str| {
        let mut message = message(uid, &format!("{uid}@x"), &[], uid as i64 * 1_000, false);
        message.headers.subject = Some(subject.into());
        message.headers.from[0].name = Some(name.into());
        message.headers.preview = Some(preview.into());
        message
    };
    store
        .insert_messages(
            "alice",
            inbox,
            &[
                with(1, "会議のお知らせ", "山田太郎", "明日は10時です"),
                with(2, "你好，世界。会议通知", "王伟", "ＰＤＦ資料を送ります"),
                with(3, "다음 회의를 시작합니다", "김민수", "안녕하세요"),
                with(4, "สวัสดีชาวโลก", "Somchai", "Résumé du projet"),
            ],
        )
        .unwrap();
    let found = |query: &str| -> Vec<u32> {
        let mut uids: Vec<u32> = store
            .search(query, 10, &[])
            .unwrap()
            .iter()
            .map(|hit| hit.email.received_at as u32 / 1_000)
            .collect();
        uids.sort_unstable();
        uids
    };
    assert_eq!(found("お知らせ"), [1]);
    assert_eq!(found("会議"), [1]);
    assert_eq!(found("太郎"), [1]);
    assert_eq!(found("10時"), [1]);
    assert_eq!(found("知会"), [0u32; 0]);
    assert_eq!(found("会议通知"), [2]);
    assert_eq!(found("世界"), [2]);
    assert_eq!(found("pdf"), [2]);
    assert_eq!(found("資料"), [2]);
    assert_eq!(found("의를"), [3]);
    assert_eq!(found("회의"), [3]);
    assert_eq!(found("ชาวโลก"), [4]);
    assert_eq!(found("โลก"), [4]);
    assert_eq!(found("resu proj"), [4]);
    assert_eq!(found("bob@ex"), [1, 2, 3, 4]);

    let id = store.search("お知らせ", 1, &[]).unwrap()[0].email.id;
    store
        .save_body(
            id,
            &RenderedBody {
                html: None,
                text: "年末年始の営業日についてご案内します".into(),
                bcc: Vec::new(),
                has_remote_content: false,
                attachments: Vec::new(),
                unsubscribe: None,
                calendar: None,
            },
        )
        .unwrap();
    assert_eq!(found("営業日"), [1]);
    assert_eq!(found("お知らせ"), [1]);
}

fn unread_only() -> ThreadFilter {
    ThreadFilter {
        unread: true,
        ..ThreadFilter::default()
    }
}

fn address(email: &str) -> Address {
    Address {
        name: None,
        email: email.into(),
    }
}

fn subjects(store: &Store, scope: ThreadScope, filter: &ThreadFilter) -> Vec<String> {
    store
        .list_threads(scope, filter, None, None, 10)
        .unwrap()
        .threads
        .into_iter()
        .map(|thread| thread.latest.subject.unwrap())
        .collect()
}

#[test]
fn filter_combines_include_criteria_with_or() {
    let (store, _directory, inbox, _) = setup();
    let mut flagged = message(2, "b@x", &[], 2_000, true);
    flagged.flags.flagged = true;
    store
        .insert_messages(
            "alice",
            inbox,
            &[
                message(1, "a@x", &[], 3_000, false),
                flagged,
                message(3, "c@x", &[], 1_000, true),
            ],
        )
        .unwrap();
    let scope = ThreadScope::Mailbox(inbox);

    let unread_or_flagged = ThreadFilter {
        unread: true,
        flagged: true,
        ..ThreadFilter::default()
    };
    assert_eq!(
        subjects(&store, scope, &unread_or_flagged),
        ["Subject 1", "Subject 2"]
    );
    let unread = ThreadFilter {
        unread: true,
        ..ThreadFilter::default()
    };
    assert_eq!(subjects(&store, scope, &unread), ["Subject 1"]);
    assert_eq!(subjects(&store, scope, &ThreadFilter::default()).len(), 3);
}

#[test]
fn filter_ands_sections() {
    let (store, _directory, inbox, _) = setup();
    let mut with_attachment = message(1, "a@x", &[], 2_000, false);
    with_attachment.headers.has_attachment = true;
    store
        .insert_messages(
            "alice",
            inbox,
            &[with_attachment, message(2, "b@x", &[], 1_000, false)],
        )
        .unwrap();

    let filter = ThreadFilter {
        unread: true,
        with_attachment: true,
        ..ThreadFilter::default()
    };
    assert_eq!(
        subjects(&store, ThreadScope::Mailbox(inbox), &filter),
        ["Subject 1"]
    );
}

#[test]
fn to_me_and_cc_me_match_the_account_address_case_insensitively() {
    let (store, _directory, inbox, _) = setup();
    let mut to_me = message(1, "a@x", &[], 3_000, true);
    to_me.headers.to = vec![address("Alice@Example.com")];
    let mut cc_me = message(2, "b@x", &[], 2_000, true);
    cc_me.headers.to = vec![address("team@example.com")];
    cc_me.headers.cc = vec![address("alice@example.com")];
    let mut other = message(3, "c@x", &[], 1_000, true);
    other.headers.to = vec![address("team@example.com")];
    store
        .insert_messages("alice", inbox, &[to_me, cc_me, other])
        .unwrap();
    let scope = ThreadScope::Mailbox(inbox);

    let to = ThreadFilter {
        to_me: true,
        ..ThreadFilter::default()
    };
    assert_eq!(subjects(&store, scope, &to), ["Subject 1"]);
    let cc = ThreadFilter {
        cc_me: true,
        ..ThreadFilter::default()
    };
    assert_eq!(subjects(&store, scope, &cc), ["Subject 2"]);
    let either = ThreadFilter {
        to_me: true,
        cc_me: true,
        ..ThreadFilter::default()
    };
    assert_eq!(subjects(&store, scope, &either), ["Subject 1", "Subject 2"]);
}

#[test]
fn since_keeps_threads_received_from_then() {
    let (store, _directory, inbox, _) = setup();
    store
        .insert_messages(
            "alice",
            inbox,
            &[
                message(1, "a@x", &[], 1_000, true),
                message(2, "b@x", &[], 3_000, true),
            ],
        )
        .unwrap();

    let filter = ThreadFilter {
        since: Some(2_000),
        ..ThreadFilter::default()
    };
    assert_eq!(
        subjects(&store, ThreadScope::Mailbox(inbox), &filter),
        ["Subject 2"]
    );
}

#[test]
fn account_ids_limit_the_unified_list() {
    let (store, _directory, inbox, _) = setup();
    store.insert_account(&test_support::account("bob")).unwrap();
    store
        .replace_mailboxes(
            "bob",
            &[RemoteMailbox {
                remote_name: "INBOX".into(),
                name: "INBOX".into(),
                depth: 0,
                role: Some(MailboxRole::Inbox),
                selectable: true,
            }],
        )
        .unwrap();
    let bob_inbox = store
        .mailbox_by_role("bob", MailboxRole::Inbox)
        .unwrap()
        .unwrap()
        .id;
    store
        .insert_messages("alice", inbox, &[message(1, "a@x", &[], 2_000, true)])
        .unwrap();
    store
        .insert_messages("bob", bob_inbox, &[message(2, "b@x", &[], 1_000, true)])
        .unwrap();

    let alice_only = ThreadFilter {
        account_ids: vec!["alice".into()],
        ..ThreadFilter::default()
    };
    assert_eq!(
        subjects(&store, ThreadScope::Unified, &alice_only),
        ["Subject 1"]
    );
    assert_eq!(
        subjects(&store, ThreadScope::Unified, &ThreadFilter::default()).len(),
        2
    );
}

#[test]
fn kept_threads_bypass_criteria_but_not_category() {
    let (store, _directory, inbox, _) = setup();
    store
        .insert_messages(
            "alice",
            inbox,
            &[
                message(1, "a@x", &[], 2_000, true),
                message(2, "b@x", &[], 1_000, true),
            ],
        )
        .unwrap();
    let scope = ThreadScope::Mailbox(inbox);
    let read = store
        .list_threads(scope, &ThreadFilter::default(), None, None, 10)
        .unwrap()
        .threads[1]
        .thread_id;

    let filter = ThreadFilter {
        unread: true,
        keep_thread_ids: vec![read],
        ..ThreadFilter::default()
    };
    assert_eq!(subjects(&store, scope, &filter), ["Subject 2"]);
    assert!(
        store
            .list_threads(scope, &filter, Some(Category::Updates), None, 10)
            .unwrap()
            .threads
            .is_empty()
    );
}

#[test]
fn kept_threads_page_in_date_order() {
    let (store, _directory, inbox, _) = setup();
    store
        .insert_messages(
            "alice",
            inbox,
            &[
                message(1, "a@x", &[], 3_000, false),
                message(2, "b@x", &[], 2_000, true),
                message(3, "c@x", &[], 1_000, false),
            ],
        )
        .unwrap();
    let scope = ThreadScope::Mailbox(inbox);
    let read = store
        .list_threads(scope, &ThreadFilter::default(), None, None, 10)
        .unwrap()
        .threads[1]
        .thread_id;
    let filter = ThreadFilter {
        unread: true,
        keep_thread_ids: vec![read],
        ..ThreadFilter::default()
    };

    let mut seen = Vec::new();
    let mut cursor = None;
    loop {
        let page = store
            .list_threads(scope, &filter, None, cursor.as_deref(), 1)
            .unwrap();
        seen.extend(
            page.threads
                .into_iter()
                .map(|thread| thread.latest.subject.unwrap()),
        );
        match page.next_cursor {
            Some(next) => cursor = Some(next),
            None => break,
        }
    }
    assert_eq!(seen, ["Subject 1", "Subject 2", "Subject 3"]);
}

#[test]
fn groups_emails_by_the_mailboxes_that_hold_them() {
    let (store, _directory, inbox, trash) = setup();
    store
        .insert_messages("alice", inbox, &[message(1, "a@x", &[], 1_000, true)])
        .unwrap();
    store
        .insert_messages("alice", trash, &[message(9, "a@x", &[], 1_000, true)])
        .unwrap();
    let email_id = store
        .list_threads(
            ThreadScope::Mailbox(inbox),
            &ThreadFilter::default(),
            None,
            None,
            10,
        )
        .unwrap()
        .threads[0]
        .latest
        .id;
    assert_eq!(
        store.email_mailboxes(&[email_id], inbox).unwrap(),
        vec![(inbox, vec![email_id])]
    );
    assert_eq!(
        store.email_mailboxes(&[email_id], trash).unwrap(),
        vec![(trash, vec![email_id])]
    );
}

fn setup_with_folders() -> (Store, std::path::PathBuf, [i64; 5]) {
    let (store, directory, _, _) = setup();
    let folder = |name: &str, role| RemoteMailbox {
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
                folder("INBOX", Some(MailboxRole::Inbox)),
                folder("Trash", Some(MailboxRole::Trash)),
                folder("Junk", Some(MailboxRole::Junk)),
                folder("Sent", Some(MailboxRole::Sent)),
                folder("Projects", None),
            ],
        )
        .unwrap();
    let mailboxes = store.list_mailboxes(Some("alice")).unwrap();
    let id = |name: &str| {
        mailboxes
            .iter()
            .find(|mailbox| mailbox.name == name)
            .unwrap()
            .id
    };
    let ids = [
        id("INBOX"),
        id("Trash"),
        id("Junk"),
        id("Sent"),
        id("Projects"),
    ];
    (store, directory, ids)
}

fn latest_email_in(store: &Store, mailbox_id: i64) -> i64 {
    store
        .list_threads(
            ThreadScope::Mailbox(mailbox_id),
            &ThreadFilter::default(),
            None,
            None,
            10,
        )
        .unwrap()
        .threads[0]
        .latest
        .id
}

#[test]
fn a_trash_context_takes_its_own_copy_and_moves_other_messages_from_their_mailbox() {
    let (store, _directory, [inbox, trash, _, sent, _]) = setup_with_folders();
    store
        .insert_messages("alice", inbox, &[message(1, "a@x", &[], 1_000, true)])
        .unwrap();
    store
        .insert_messages("alice", trash, &[message(9, "a@x", &[], 1_000, true)])
        .unwrap();
    store
        .insert_messages("alice", sent, &[message(2, "b@x", &["a@x"], 2_000, true)])
        .unwrap();
    let held_in_trash = latest_email_in(&store, trash);
    let sent_reply = latest_email_in(&store, sent);

    assert_eq!(
        store
            .email_mailboxes(&[held_in_trash, sent_reply], trash)
            .unwrap(),
        vec![(trash, vec![held_in_trash]), (sent, vec![sent_reply])]
    );
}

#[test]
fn a_junk_context_takes_its_own_copy_and_moves_other_messages_from_their_mailbox() {
    let (store, _directory, [inbox, _, junk, _, _]) = setup_with_folders();
    store
        .insert_messages("alice", junk, &[message(9, "a@x", &[], 1_000, true)])
        .unwrap();
    store
        .insert_messages("alice", inbox, &[message(1, "a@x", &[], 1_000, true)])
        .unwrap();
    store
        .insert_messages("alice", inbox, &[message(2, "b@x", &["a@x"], 2_000, true)])
        .unwrap();
    let held_in_junk = latest_email_in(&store, junk);
    let inbox_reply = latest_email_in(&store, inbox);

    assert_eq!(
        store
            .email_mailboxes(&[held_in_junk, inbox_reply], junk)
            .unwrap(),
        vec![(inbox, vec![inbox_reply]), (junk, vec![held_in_junk])]
    );
}

#[test]
fn a_message_in_a_mailbox_without_role_leaves_it_from_any_context() {
    let (store, _directory, [inbox, trash, junk, _, projects]) = setup_with_folders();
    store
        .insert_messages("alice", projects, &[message(1, "a@x", &[], 1_000, true)])
        .unwrap();
    let email_id = latest_email_in(&store, projects);

    for context in [inbox, trash, junk] {
        assert_eq!(
            store.email_mailboxes(&[email_id], context).unwrap(),
            vec![(projects, vec![email_id])]
        );
    }
}

#[test]
fn a_message_moved_out_of_two_mailboxes_counts_once_in_the_trash() {
    let (store, _directory, [inbox, trash, _, _, projects]) = setup_with_folders();
    for mailbox_id in [inbox, projects] {
        store
            .insert_messages("alice", mailbox_id, &[message(1, "a@x", &[], 1_000, false)])
            .unwrap();
    }
    let email_id = latest_email_in(&store, inbox);

    for source in [inbox, projects] {
        store.move_emails(&[email_id], source, Some(trash)).unwrap();
    }

    let trash_counts = store.mailbox(trash).unwrap();
    assert_eq!(
        (trash_counts.total_count, trash_counts.unread_count),
        (1, 1)
    );
}

fn projects_folder(store: &Store) -> i64 {
    let remote = |name: &str, role| RemoteMailbox {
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
                remote("Trash", Some(MailboxRole::Trash)),
                remote("Projects", None),
            ],
        )
        .unwrap();
    store
        .list_mailboxes(Some("alice"))
        .unwrap()
        .into_iter()
        .find(|mailbox| mailbox.remote_name == "Projects")
        .unwrap()
        .id
}

fn unified_subjects(store: &Store) -> Vec<String> {
    subjects(store, ThreadScope::Unified, &ThreadFilter::default())
}

#[test]
fn turning_a_folder_on_adds_its_existing_threads_to_all_inboxes_at_once() {
    let (store, _directory, _inbox, _) = setup();
    let projects = projects_folder(&store);
    store
        .insert_messages("alice", projects, &[message(1, "a@x", &[], 1_000, false)])
        .unwrap();
    assert!(unified_subjects(&store).is_empty());

    store.set_mailbox_in_unified(projects, true).unwrap();
    assert_eq!(unified_subjects(&store), ["Subject 1"]);

    store.set_mailbox_in_unified(projects, false).unwrap();
    assert!(unified_subjects(&store).is_empty());
}

#[test]
fn mail_arriving_in_a_folder_shown_in_all_inboxes_is_listed_there() {
    let (store, _directory, _inbox, _) = setup();
    let projects = projects_folder(&store);
    store.set_mailbox_in_unified(projects, true).unwrap();

    store
        .insert_messages("alice", projects, &[message(1, "a@x", &[], 1_000, false)])
        .unwrap();

    assert_eq!(unified_subjects(&store), ["Subject 1"]);
}

fn refresh_projects_folder(store: &Store, role: Option<MailboxRole>, selectable: bool) {
    let remote = |name: &str, role, selectable| RemoteMailbox {
        remote_name: name.into(),
        name: name.into(),
        depth: 0,
        role,
        selectable,
    };
    store
        .replace_mailboxes(
            "alice",
            &[
                remote("INBOX", Some(MailboxRole::Inbox), true),
                remote("Trash", Some(MailboxRole::Trash), true),
                remote("Projects", role, selectable),
            ],
        )
        .unwrap();
}

#[test]
fn an_unchanged_folder_refresh_keeps_its_threads_in_all_inboxes() {
    let (store, _directory, _inbox, _) = setup();
    let projects = projects_folder(&store);
    store.set_mailbox_in_unified(projects, true).unwrap();
    store
        .insert_messages("alice", projects, &[message(1, "a@x", &[], 1_000, false)])
        .unwrap();

    refresh_projects_folder(&store, None, true);

    assert!(store.mailbox(projects).unwrap().in_unified);
    assert_eq!(unified_subjects(&store), ["Subject 1"]);
}

#[test]
fn a_folder_that_gets_a_special_role_leaves_all_inboxes() {
    let (store, _directory, _inbox, _) = setup();
    let projects = projects_folder(&store);
    store.set_mailbox_in_unified(projects, true).unwrap();
    store
        .insert_messages("alice", projects, &[message(1, "a@x", &[], 1_000, false)])
        .unwrap();

    refresh_projects_folder(&store, Some(MailboxRole::Junk), true);

    assert!(!store.mailbox(projects).unwrap().in_unified);
    assert!(unified_subjects(&store).is_empty());
}

#[test]
fn a_folder_that_stops_being_selectable_leaves_all_inboxes() {
    let (store, _directory, _inbox, _) = setup();
    let projects = projects_folder(&store);
    store.set_mailbox_in_unified(projects, true).unwrap();
    store
        .insert_messages("alice", projects, &[message(1, "a@x", &[], 1_000, false)])
        .unwrap();

    refresh_projects_folder(&store, None, false);

    assert!(!store.mailbox(projects).unwrap().in_unified);
    assert!(unified_subjects(&store).is_empty());
}

fn new_mail_subjects(store: &Store) -> Vec<String> {
    store
        .take_new_mail("alice")
        .unwrap()
        .into_iter()
        .map(|new_message| new_message.email.subject.unwrap())
        .collect()
}

#[test]
fn new_mail_in_a_folder_shown_in_all_inboxes_is_notified_once() {
    let (store, _directory, _inbox, _) = setup();
    let projects = projects_folder(&store);
    store.set_mailbox_in_unified(projects, true).unwrap();

    store
        .insert_messages(
            "alice",
            projects,
            &[message(1, "a@x", &[], mail_model::now_millis(), false)],
        )
        .unwrap();

    assert_eq!(new_mail_subjects(&store), ["Subject 1"]);
    assert!(new_mail_subjects(&store).is_empty());
}

#[test]
fn mail_a_folder_held_before_joining_all_inboxes_is_never_notified() {
    let (store, _directory, _inbox, _) = setup();
    let projects = projects_folder(&store);
    store.set_notified_until("alice", 500).unwrap();
    store
        .insert_messages("alice", projects, &[message(1, "a@x", &[], 1_000, false)])
        .unwrap();

    store.set_mailbox_in_unified(projects, true).unwrap();
    store
        .insert_messages("alice", projects, &[message(2, "b@x", &[], 2_000, false)])
        .unwrap();

    assert!(new_mail_subjects(&store).is_empty());
}

#[test]
fn inbox_mail_waiting_to_be_notified_stays_notified_when_a_folder_joins_all_inboxes() {
    let (store, _directory, inbox, _) = setup();
    let projects = projects_folder(&store);
    store
        .insert_messages("alice", inbox, &[message(1, "a@x", &[], 2_000, false)])
        .unwrap();
    store
        .insert_messages("alice", projects, &[message(2, "b@x", &[], 3_000, false)])
        .unwrap();

    store.set_mailbox_in_unified(projects, true).unwrap();

    assert_eq!(new_mail_subjects(&store), ["Subject 1"]);
}

#[test]
fn a_folder_taken_out_of_all_inboxes_stops_notifying() {
    let (store, _directory, _inbox, _) = setup();
    let projects = projects_folder(&store);
    store.set_mailbox_in_unified(projects, true).unwrap();
    store.set_mailbox_in_unified(projects, false).unwrap();

    store
        .insert_messages(
            "alice",
            projects,
            &[message(1, "a@x", &[], mail_model::now_millis(), false)],
        )
        .unwrap();

    assert!(new_mail_subjects(&store).is_empty());
}

#[test]
fn turning_a_folder_on_again_keeps_its_new_mail_to_notify() {
    let (store, _directory, _inbox, _) = setup();
    let projects = projects_folder(&store);
    store.set_mailbox_in_unified(projects, true).unwrap();
    store
        .insert_messages(
            "alice",
            projects,
            &[message(1, "a@x", &[], mail_model::now_millis(), false)],
        )
        .unwrap();

    store.set_mailbox_in_unified(projects, true).unwrap();

    assert_eq!(new_mail_subjects(&store), ["Subject 1"]);
}

#[test]
fn a_message_in_the_inbox_and_in_a_folder_shown_in_all_inboxes_is_notified_once_from_the_inbox() {
    let (store, _directory, inbox, _) = setup();
    let projects = projects_folder(&store);
    store.set_mailbox_in_unified(projects, true).unwrap();
    let received_at = mail_model::now_millis();

    store
        .insert_messages(
            "alice",
            projects,
            &[message(1, "a@x", &[], received_at, false)],
        )
        .unwrap();
    store
        .insert_messages(
            "alice",
            inbox,
            &[message(1, "a@x", &[], received_at, false)],
        )
        .unwrap();

    let notified_mailboxes: Vec<i64> = store
        .take_new_mail("alice")
        .unwrap()
        .into_iter()
        .map(|new_message| new_message.mailbox_id)
        .collect();
    assert_eq!(notified_mailboxes, [inbox]);
}

fn a_moment_later() -> i64 {
    std::thread::sleep(std::time::Duration::from_millis(5));
    mail_model::now_millis()
}

#[test]
fn older_folder_mail_synced_after_newer_inbox_mail_is_notified_once() {
    let (store, _directory, inbox, _) = setup();
    let projects = projects_folder(&store);
    store.set_mailbox_in_unified(projects, true).unwrap();
    let folder_mail_received_at = mail_model::now_millis();
    store
        .insert_messages(
            "alice",
            inbox,
            &[message(1, "a@x", &[], a_moment_later(), false)],
        )
        .unwrap();
    assert_eq!(new_mail_subjects(&store), ["Subject 1"]);

    store
        .insert_messages(
            "alice",
            projects,
            &[message(2, "b@x", &[], folder_mail_received_at, false)],
        )
        .unwrap();

    assert_eq!(new_mail_subjects(&store), ["Subject 2"]);
    assert!(new_mail_subjects(&store).is_empty());
}

#[test]
fn a_message_notified_from_one_copy_is_not_notified_again_from_the_other() {
    let (store, _directory, inbox, _) = setup();
    let projects = projects_folder(&store);
    store.set_mailbox_in_unified(projects, true).unwrap();
    let received_at = a_moment_later();
    store
        .insert_messages(
            "alice",
            inbox,
            &[message(1, "a@x", &[], received_at, false)],
        )
        .unwrap();
    store
        .insert_messages(
            "alice",
            projects,
            &[message(2, "b@x", &[], received_at, false)],
        )
        .unwrap();
    assert_eq!(new_mail_subjects(&store), ["Subject 1", "Subject 2"]);

    store
        .insert_messages(
            "alice",
            projects,
            &[message(3, "a@x", &[], received_at, false)],
        )
        .unwrap();
    store
        .insert_messages(
            "alice",
            inbox,
            &[message(4, "b@x", &[], received_at, false)],
        )
        .unwrap();

    assert!(new_mail_subjects(&store).is_empty());
}

#[test]
fn a_message_new_only_to_its_folder_copy_is_notified_from_the_inbox() {
    let (store, _directory, inbox, _) = setup();
    let projects = projects_folder(&store);
    store.set_mailbox_in_unified(projects, true).unwrap();
    let older = mail_model::now_millis();
    store
        .insert_messages(
            "alice",
            inbox,
            &[message(1, "a@x", &[], a_moment_later(), false)],
        )
        .unwrap();
    assert_eq!(new_mail_subjects(&store), ["Subject 1"]);

    store
        .insert_messages("alice", projects, &[message(2, "b@x", &[], older, false)])
        .unwrap();
    store
        .insert_messages("alice", inbox, &[message(3, "b@x", &[], older, false)])
        .unwrap();

    let notified_mailboxes: Vec<i64> = store
        .take_new_mail("alice")
        .unwrap()
        .into_iter()
        .map(|new_message| new_message.mailbox_id)
        .collect();
    assert_eq!(notified_mailboxes, [inbox]);
}

#[test]
fn mail_moved_into_the_inbox_does_not_raise_the_notification_floor() {
    let (store, _directory, inbox, _) = setup();
    let projects = projects_folder(&store);
    let now = mail_model::now_millis();
    store
        .insert_messages(
            "alice",
            projects,
            &[message(1, "a@x", &[], now - 1_000, true)],
        )
        .unwrap();
    store
        .insert_messages(
            "alice",
            inbox,
            &[message(2, "b@x", &[], now - 10_000, false)],
        )
        .unwrap();
    assert_eq!(new_mail_subjects(&store), ["Subject 2"]);
    store
        .move_emails(&[latest_email_in(&store, projects)], projects, Some(inbox))
        .unwrap();
    store.advance_notified_until("alice").unwrap();

    store
        .insert_messages(
            "alice",
            inbox,
            &[message(3, "c@x", &[], now - 5_000, false)],
        )
        .unwrap();

    assert_eq!(new_mail_subjects(&store), ["Subject 3"]);
}

#[test]
fn mail_moved_into_a_folder_shown_in_all_inboxes_does_not_raise_its_notification_floor() {
    let (store, _directory, _inbox, trash) = setup();
    let projects = projects_folder(&store);
    store.set_mailbox_in_unified(projects, true).unwrap();
    let first_folder_mail_received_at = a_moment_later();
    let late_folder_mail_received_at = a_moment_later();
    let moved_mail_received_at = a_moment_later();
    store
        .insert_messages(
            "alice",
            trash,
            &[message(1, "a@x", &[], moved_mail_received_at, true)],
        )
        .unwrap();
    store
        .insert_messages(
            "alice",
            projects,
            &[message(2, "b@x", &[], first_folder_mail_received_at, false)],
        )
        .unwrap();
    assert_eq!(new_mail_subjects(&store), ["Subject 2"]);
    store
        .move_emails(&[latest_email_in(&store, trash)], trash, Some(projects))
        .unwrap();
    std::thread::sleep(std::time::Duration::from_millis(5));
    store.advance_notified_until("alice").unwrap();

    store
        .insert_messages(
            "alice",
            projects,
            &[message(3, "c@x", &[], late_folder_mail_received_at, false)],
        )
        .unwrap();

    assert_eq!(new_mail_subjects(&store), ["Subject 3"]);
}

#[test]
fn unread_mail_in_a_folder_shown_in_all_inboxes_counts_as_unread_in_the_inboxes() {
    let (store, _directory, _inbox, _) = setup();
    let projects = projects_folder(&store);
    store
        .insert_messages(
            "alice",
            projects,
            &[
                message(1, "a@x", &[], 1_000, false),
                message(2, "b@x", &[], 2_000, true),
            ],
        )
        .unwrap();
    let [read_email, unread_email] = [2_000, 1_000].map(|received_at| {
        store
            .list_threads(
                ThreadScope::Mailbox(projects),
                &ThreadFilter::default(),
                None,
                None,
                10,
            )
            .unwrap()
            .threads
            .into_iter()
            .find(|thread| thread.last_received_at == received_at)
            .unwrap()
            .latest
            .id
    });
    assert!(
        store
            .unread_inbox_email_ids(&[read_email, unread_email])
            .unwrap()
            .is_empty()
    );

    store.set_mailbox_in_unified(projects, true).unwrap();

    assert_eq!(
        store
            .unread_inbox_email_ids(&[read_email, unread_email])
            .unwrap(),
        [unread_email]
    );
}

fn unified_rows_matching(
    store: &Store,
    filter: &ThreadFilter,
    category: Option<Category>,
) -> Vec<(i64, String)> {
    store
        .list_threads(ThreadScope::Unified, filter, category, None, 10)
        .unwrap()
        .threads
        .into_iter()
        .map(|thread| (thread.mailbox_id, thread.latest.subject.unwrap()))
        .collect()
}

fn unified_rows(store: &Store) -> Vec<(i64, String)> {
    unified_rows_matching(store, &ThreadFilter::default(), None)
}

#[test]
fn a_conversation_also_in_a_folder_shown_in_all_inboxes_is_listed_once_from_its_newest_copy() {
    let (store, _directory, inbox, _) = setup();
    let projects = projects_folder(&store);
    store.set_mailbox_in_unified(projects, true).unwrap();
    store
        .insert_messages("alice", inbox, &[message(1, "a@x", &[], 1_000, false)])
        .unwrap();
    store
        .insert_messages(
            "alice",
            projects,
            &[
                message(1, "a@x", &[], 1_000, false),
                message(2, "b@x", &["a@x"], 2_000, false),
                message(3, "c@x", &[], 3_000, false),
            ],
        )
        .unwrap();

    assert_eq!(
        unified_rows(&store),
        [
            (projects, "Subject 3".to_string()),
            (projects, "Subject 2".to_string())
        ]
    );
}

fn folders_listed_before_the_inbox() -> (Store, std::path::PathBuf, [i64; 3]) {
    let (store, directory) = test_support::store();
    store
        .insert_account(&test_support::account("alice"))
        .unwrap();
    let folder = |name: &str, role| RemoteMailbox {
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
                folder("Clients", None),
                folder("Projects", None),
                folder("INBOX", Some(MailboxRole::Inbox)),
            ],
        )
        .unwrap();
    let mailboxes = store.list_mailboxes(Some("alice")).unwrap();
    let id = |name: &str| {
        mailboxes
            .iter()
            .find(|mailbox| mailbox.remote_name == name)
            .unwrap()
            .id
    };
    let [clients, projects, inbox] = [id("Clients"), id("Projects"), id("INBOX")];
    store.set_mailbox_in_unified(clients, true).unwrap();
    store.set_mailbox_in_unified(projects, true).unwrap();
    (store, directory, [clients, projects, inbox])
}

#[test]
fn copies_as_recent_as_the_inbox_copy_give_way_to_it() {
    let (store, _directory, [clients, projects, inbox]) = folders_listed_before_the_inbox();
    for mailbox in [clients, projects, inbox] {
        store
            .insert_messages("alice", mailbox, &[message(1, "a@x", &[], 1_000, false)])
            .unwrap();
    }

    assert_eq!(unified_rows(&store), [(inbox, "Subject 1".to_string())]);
}

#[test]
fn equally_recent_copies_in_two_folders_are_listed_from_the_first_folder() {
    let (store, _directory, [clients, projects, _inbox]) = folders_listed_before_the_inbox();
    for mailbox in [projects, clients] {
        store
            .insert_messages("alice", mailbox, &[message(1, "a@x", &[], 1_000, false)])
            .unwrap();
    }

    assert_eq!(unified_rows(&store), [(clients, "Subject 1".to_string())]);
}

#[test]
fn a_filter_lists_the_copy_of_a_conversation_that_matches_it() {
    let (store, _directory, inbox, _) = setup();
    let projects = projects_folder(&store);
    store.set_mailbox_in_unified(projects, true).unwrap();
    store
        .insert_messages("alice", inbox, &[message(1, "a@x", &[], 1_000, false)])
        .unwrap();
    store
        .insert_messages(
            "alice",
            projects,
            &[message(2, "b@x", &["a@x"], 2_000, true)],
        )
        .unwrap();

    assert_eq!(unified_rows(&store), [(projects, "Subject 2".to_string())]);
    assert_eq!(
        unified_rows_matching(&store, &unread_only(), None),
        [(inbox, "Subject 1".to_string())]
    );
}

#[test]
fn a_category_lists_the_copy_of_a_conversation_in_that_category() {
    let (store, _directory, inbox, _) = setup();
    let projects = projects_folder(&store);
    store.set_mailbox_in_unified(projects, true).unwrap();
    let mut newsletter = message(2, "news@x", &["a@x"], 2_000, false);
    newsletter.headers.signals = SendingSignals {
        bulk: true,
        ..SendingSignals::default()
    };
    newsletter.headers.from = vec![address("deals@brand.example")];
    newsletter.headers.subject = Some("Black Friday: -40%".into());
    store
        .insert_messages("alice", inbox, &[message(1, "a@x", &[], 1_000, false)])
        .unwrap();
    store
        .insert_messages("alice", projects, &[newsletter])
        .unwrap();

    assert_eq!(
        unified_rows_matching(&store, &ThreadFilter::default(), Some(Category::Primary)),
        [(inbox, "Subject 1".to_string())]
    );
    assert_eq!(
        unified_rows_matching(&store, &ThreadFilter::default(), Some(Category::Promotions)),
        [(projects, "Black Friday: -40%".to_string())]
    );
}

#[test]
fn without_folders_in_all_inboxes_the_inbox_rows_are_listed_as_before() {
    let (store, _directory, inbox, trash) = setup();
    let projects = projects_folder(&store);
    store
        .insert_messages(
            "alice",
            inbox,
            &[
                message(1, "a@x", &[], 1_000, false),
                message(2, "b@x", &[], 2_000, true),
            ],
        )
        .unwrap();
    store
        .insert_messages("alice", projects, &[message(1, "a@x", &[], 1_000, false)])
        .unwrap();
    store
        .insert_messages("alice", trash, &[message(2, "b@x", &[], 2_000, true)])
        .unwrap();

    assert_eq!(
        unified_rows(&store),
        [
            (inbox, "Subject 2".to_string()),
            (inbox, "Subject 1".to_string())
        ]
    );
}

#[test]
fn counts_from_the_server_do_not_undo_a_change_made_while_it_answered() {
    let (store, _directory, inbox, _) = setup();
    store.set_mailbox_counts(inbox, 3, 3, 0).unwrap();
    let known_unread = store.mailbox(inbox).unwrap().unread_count;
    store.set_mailbox_counts(inbox, 3, 2, known_unread).unwrap();
    assert!(!store.set_mailbox_counts(inbox, 3, 3, known_unread).unwrap());
    assert_eq!(store.mailbox(inbox).unwrap().unread_count, 2);
}
