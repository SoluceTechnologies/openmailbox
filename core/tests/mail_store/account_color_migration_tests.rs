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
    {
        let connection = Connection::open(&path).unwrap();
        migrate_with(&connection, &MIGRATIONS[..19]).unwrap();
        for (id, color) in [("a", 0), ("b", 1), ("c", 5), ("d", 11), ("e", 12)] {
            connection
                .execute(
                    "INSERT INTO account (id, email, display_name, username, imap_host, imap_port,
                       imap_security, smtp_host, smtp_port, smtp_security, color, created_at)
                     VALUES (?1, 'a@x.org', 'A', 'a', 'h', 993, 'tls', 'h', 465, 'tls', ?2, 0)",
                    rusqlite::params![id, color],
                )
                .unwrap();
        }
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
