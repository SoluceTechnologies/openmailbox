use super::*;

#[test]
fn migration_removes_blue_from_stored_account_colors() {
    let directory = std::env::temp_dir().join(format!(
        "mail-store-colors-{}-{}",
        std::process::id(),
        mail_model::now_millis()
    ));
    std::fs::create_dir_all(&directory).unwrap();
    let path = directory.join("mail.db");
    let old_colors = [("a", 0), ("b", 1), ("c", 5), ("d", 11), ("e", 12)];
    {
        let store = Store::open(&path).unwrap();
        for (id, color) in old_colors {
            let mut account = crate::test_support::account(id);
            account.color = color;
            store.insert_account(&account).unwrap();
        }
    }
    {
        let connection = Connection::open(&path).unwrap();
        connection
            .execute_batch(
                "ALTER TABLE mailbox DROP COLUMN in_unified;
                 ALTER TABLE mailbox DROP COLUMN notified_until;
                 ALTER TABLE mailbox DROP COLUMN notified_email_id;",
            )
            .unwrap();
        connection
            .pragma_update(None, "user_version", (MIGRATIONS.len() - 2) as i64)
            .unwrap();
    }

    let store = Store::open(&path).unwrap();
    let color = |id: &str| store.account(id).unwrap().color;

    assert_eq!(color("b"), 0);
    assert_eq!(color("c"), 4);
    assert_eq!(color("d"), 10);
    assert_eq!(color("a"), 1);
    assert_eq!(color("e"), 1);
    assert!(store.next_account_color().unwrap() < 11);
    std::fs::remove_dir_all(&directory).ok();
}
