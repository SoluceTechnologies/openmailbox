use super::*;
use crate::test_support;

fn remote(name: &str, role: Option<MailboxRole>) -> RemoteMailbox {
    RemoteMailbox {
        remote_name: name.into(),
        name: name.into(),
        depth: 0,
        role,
        selectable: true,
    }
}

fn nested(remote_name: &str, depth: u32, role: Option<MailboxRole>) -> RemoteMailbox {
    RemoteMailbox {
        remote_name: remote_name.into(),
        name: remote_name.rsplit(['.', '/']).next().unwrap().into(),
        depth,
        role,
        selectable: true,
    }
}

#[test]
fn list_mailboxes_gives_each_subfolder_its_parent() {
    let (store, _directory) = test_support::store();
    store
        .insert_account(&test_support::account("alice"))
        .unwrap();
    store
        .replace_mailboxes(
            "alice",
            &[
                nested("INBOX", 0, Some(MailboxRole::Inbox)),
                nested("INBOX.Sent", 1, Some(MailboxRole::Sent)),
                nested("INBOX.Spam", 1, None),
                nested("INBOX.Spam.Junk", 2, Some(MailboxRole::Junk)),
                nested("INBOX.Sentinel", 1, None),
                nested("Projects", 0, None),
                nested("Projects/2026", 1, None),
                nested("Pro/Orphan", 1, None),
            ],
        )
        .unwrap();

    let mailboxes = store.list_mailboxes(Some("alice")).unwrap();
    let id_of = |name: &str| {
        mailboxes
            .iter()
            .find(|mailbox| mailbox.remote_name == name)
            .unwrap()
            .id
    };
    let parent_of = |name: &str| {
        mailboxes
            .iter()
            .find(|mailbox| mailbox.remote_name == name)
            .unwrap()
            .parent_id
    };
    assert_eq!(parent_of("INBOX"), None);
    assert_eq!(parent_of("INBOX.Sent"), Some(id_of("INBOX")));
    assert_eq!(parent_of("INBOX.Spam.Junk"), Some(id_of("INBOX.Spam")));
    assert_eq!(parent_of("INBOX.Sentinel"), Some(id_of("INBOX")));
    assert_eq!(parent_of("Projects/2026"), Some(id_of("Projects")));
    assert_eq!(parent_of("Pro/Orphan"), None);
}

#[test]
fn replace_mailboxes_keeps_ids_and_removes_missing_ones() {
    let (store, _directory) = test_support::store();
    store
        .insert_account(&test_support::account("alice"))
        .unwrap();
    store
        .replace_mailboxes(
            "alice",
            &[
                remote("INBOX", Some(MailboxRole::Inbox)),
                remote("Old", None),
            ],
        )
        .unwrap();
    let inbox_id = store
        .mailbox_by_role("alice", MailboxRole::Inbox)
        .unwrap()
        .unwrap()
        .id;

    store
        .replace_mailboxes(
            "alice",
            &[
                remote("INBOX", Some(MailboxRole::Inbox)),
                remote("Sent", Some(MailboxRole::Sent)),
            ],
        )
        .unwrap();

    let names: Vec<String> = store
        .list_mailboxes(Some("alice"))
        .unwrap()
        .into_iter()
        .map(|mailbox| mailbox.name)
        .collect();
    assert_eq!(names, vec!["INBOX", "Sent"]);
    assert_eq!(
        store
            .mailbox_by_role("alice", MailboxRole::Inbox)
            .unwrap()
            .unwrap()
            .id,
        inbox_id
    );
}

#[test]
fn replace_mailboxes_refuses_a_list_without_inbox() {
    let (store, _directory) = test_support::store();
    store
        .insert_account(&test_support::account("alice"))
        .unwrap();
    let listed = [
        remote("INBOX", Some(MailboxRole::Inbox)),
        remote("Sent", Some(MailboxRole::Sent)),
    ];
    store.replace_mailboxes("alice", &listed).unwrap();

    assert!(matches!(
        store.replace_mailboxes("alice", &[]),
        Err(Error::Server(_))
    ));

    assert_eq!(store.list_mailboxes(Some("alice")).unwrap().len(), 2);
}

fn listed_names(store: &Store, account_id: &str) -> Vec<String> {
    store
        .list_mailboxes(Some(account_id))
        .unwrap()
        .into_iter()
        .map(|mailbox| mailbox.remote_name)
        .collect()
}

#[test]
fn list_mailboxes_puts_subfolders_right_under_their_parent() {
    let (store, _directory) = test_support::store();
    store
        .insert_account(&test_support::account("alice"))
        .unwrap();
    store
        .replace_mailboxes(
            "alice",
            &[
                nested("Projects/Clients/Acme", 2, None),
                nested("Trash", 0, Some(MailboxRole::Trash)),
                nested("Archive/2021", 1, None),
                nested("Junk", 0, Some(MailboxRole::Junk)),
                nested("Projects", 0, None),
                nested("Archive/2020", 1, None),
                nested("Sent", 0, Some(MailboxRole::Sent)),
                nested("Archive", 0, Some(MailboxRole::Archive)),
                nested("Projects/Clients", 1, None),
                nested("Drafts", 0, Some(MailboxRole::Drafts)),
                nested("INBOX", 0, Some(MailboxRole::Inbox)),
            ],
        )
        .unwrap();

    assert_eq!(
        listed_names(&store, "alice"),
        [
            "INBOX",
            "Drafts",
            "Sent",
            "Archive",
            "Archive/2020",
            "Archive/2021",
            "Junk",
            "Trash",
            "Projects",
            "Projects/Clients",
            "Projects/Clients/Acme",
        ]
    );
}

#[test]
fn list_mailboxes_puts_inbox_children_right_after_inbox() {
    let (store, _directory) = test_support::store();
    store
        .insert_account(&test_support::account("alice"))
        .unwrap();
    store
        .replace_mailboxes(
            "alice",
            &[
                nested("INBOX", 0, Some(MailboxRole::Inbox)),
                nested("Drafts", 0, Some(MailboxRole::Drafts)),
                nested("INBOX.Receipts", 1, None),
            ],
        )
        .unwrap();

    assert_eq!(
        listed_names(&store, "alice"),
        ["INBOX", "INBOX.Receipts", "Drafts"]
    );
}

#[test]
fn list_mailboxes_keeps_accounts_grouped_in_creation_order() {
    let (store, _directory) = test_support::store();
    let mut second = test_support::account("bob");
    second.created_at = 10;
    store
        .insert_account(&test_support::account("alice"))
        .unwrap();
    store.insert_account(&second).unwrap();
    for account_id in ["bob", "alice"] {
        store
            .replace_mailboxes(
                account_id,
                &[
                    nested("INBOX", 0, Some(MailboxRole::Inbox)),
                    nested("Archive/2020", 1, None),
                    nested("Archive", 0, Some(MailboxRole::Archive)),
                ],
            )
            .unwrap();
    }

    let accounts: Vec<String> = store
        .list_mailboxes(None)
        .unwrap()
        .into_iter()
        .map(|mailbox| format!("{}:{}", mailbox.account_id, mailbox.remote_name))
        .collect();
    assert_eq!(
        accounts,
        [
            "alice:INBOX",
            "alice:Archive",
            "alice:Archive/2020",
            "bob:INBOX",
            "bob:Archive",
            "bob:Archive/2020",
        ]
    );
}

#[test]
fn list_mailboxes_treats_a_child_without_a_listed_parent_as_top_level() {
    let (store, _directory) = test_support::store();
    store
        .insert_account(&test_support::account("alice"))
        .unwrap();
    store
        .replace_mailboxes(
            "alice",
            &[
                nested("INBOX", 0, Some(MailboxRole::Inbox)),
                nested("Pro/Orphan", 1, None),
                nested("Archive", 0, Some(MailboxRole::Archive)),
            ],
        )
        .unwrap();

    assert_eq!(
        listed_names(&store, "alice"),
        ["INBOX", "Archive", "Pro/Orphan"]
    );
}

fn store_with_projects_folder() -> (Store, std::path::PathBuf, i64, i64) {
    let (store, directory) = test_support::store();
    store
        .insert_account(&test_support::account("alice"))
        .unwrap();
    store
        .replace_mailboxes(
            "alice",
            &[
                nested("INBOX", 0, Some(MailboxRole::Inbox)),
                nested("Trash", 0, Some(MailboxRole::Trash)),
                nested("Projects", 0, None),
            ],
        )
        .unwrap();
    let mailboxes = store.list_mailboxes(Some("alice")).unwrap();
    let id_of = |name: &str| {
        mailboxes
            .iter()
            .find(|mailbox| mailbox.remote_name == name)
            .unwrap()
            .id
    };
    let inbox = id_of("INBOX");
    let projects = id_of("Projects");
    (store, directory, inbox, projects)
}

#[test]
fn a_new_custom_folder_is_not_shown_in_all_inboxes() {
    let (store, _directory, _inbox, projects) = store_with_projects_folder();

    assert!(!store.mailbox(projects).unwrap().in_unified);
}

#[test]
fn a_folder_keeps_showing_in_all_inboxes_after_the_folder_list_refreshes() {
    let (store, _directory, _inbox, projects) = store_with_projects_folder();
    store.set_mailbox_in_unified(projects, true).unwrap();

    store
        .replace_mailboxes(
            "alice",
            &[
                nested("INBOX", 0, Some(MailboxRole::Inbox)),
                nested("Trash", 0, Some(MailboxRole::Trash)),
                nested("Projects", 0, None),
            ],
        )
        .unwrap();

    assert!(store.mailbox(projects).unwrap().in_unified);
}

#[test]
fn showing_a_folder_in_all_inboxes_can_be_turned_off_again() {
    let (store, _directory, _inbox, projects) = store_with_projects_folder();
    store.set_mailbox_in_unified(projects, true).unwrap();
    store.set_mailbox_in_unified(projects, false).unwrap();

    assert!(!store.mailbox(projects).unwrap().in_unified);
}

#[test]
fn the_inbox_and_special_role_folders_cannot_be_chosen_for_all_inboxes() {
    let (store, _directory, inbox, _projects) = store_with_projects_folder();
    let trash = store
        .mailbox_by_role("alice", MailboxRole::Trash)
        .unwrap()
        .unwrap()
        .id;

    assert!(matches!(
        store.set_mailbox_in_unified(inbox, true),
        Err(Error::InvalidInput(_))
    ));
    assert!(matches!(
        store.set_mailbox_in_unified(trash, true),
        Err(Error::InvalidInput(_))
    ));
    assert!(!store.mailbox(trash).unwrap().in_unified);
}

#[test]
fn choosing_an_unknown_folder_for_all_inboxes_is_not_found() {
    let (store, _directory, _inbox, _projects) = store_with_projects_folder();

    assert!(matches!(
        store.set_mailbox_in_unified(9_999, true),
        Err(Error::NotFound)
    ));
}
