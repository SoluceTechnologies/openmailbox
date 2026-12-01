use mail_model::RenderedBody;

use super::*;

const SEED: &str = r#"INSERT INTO account (id, email, display_name, username, imap_host, imap_port, imap_security, smtp_host, smtp_port, smtp_security, color, created_at)
     VALUES ('a', 'a@x.org', 'A', 'a', 'h', 993, 'tls', 'h', 465, 'tls', 0, 0);
   INSERT INTO thread (id, account_id, root) VALUES (1, 'a', 'r@x');
   INSERT INTO email (id, account_id, thread_id, from_json, to_json, cc_json, reply_to_json, received_at, body_state)
     VALUES (7, 'a', 1, '[]', '[]', '[]', '[]', 1000, 2), (8, 'a', 1, '[]', '[]', '[]', '[]', 1000, 2);"#;

fn fresh_path(name: &str) -> std::path::PathBuf {
    let directory = std::env::temp_dir().join(format!("mail-store-{name}-{}", std::process::id()));
    std::fs::create_dir_all(&directory).unwrap();
    let path = directory.join("mail.db");
    let _ = std::fs::remove_file(&path);
    path
}

#[test]
fn fetches_cached_signed_bodies_again_to_mark_them() {
    let path = fresh_path("cached-signed");
    {
        let connection = Connection::open(&path).unwrap();
        migrate_with(&connection, &MIGRATIONS[..17]).unwrap();
        connection.execute_batch(SEED).unwrap();
        connection
            .execute_batch(
                r#"INSERT INTO email_body (email_id, html, text, attachments_json, has_remote_content) VALUES
                     (7, NULL, 'Signed', '[{"index":0,"filename":"signature.asc","mime_type":"application/pgp-signature","size":10}]', 0),
                     (8, NULL, 'Plain', '[]', 0);"#,
            )
            .unwrap();
    }
    let store = Store::open(&path).unwrap();
    assert!(store.body(7).unwrap().is_none());
    assert!(!store.body(8).unwrap().unwrap().pgp_signed);
    std::fs::remove_dir_all(path.parent().unwrap()).ok();
}

#[test]
fn fetches_cached_encrypted_bodies_again_to_mark_them() {
    let path = fresh_path("cached-encrypted");
    {
        let connection = Connection::open(&path).unwrap();
        migrate_with(&connection, &MIGRATIONS[..18]).unwrap();
        connection.execute_batch(SEED).unwrap();
        connection
            .execute_batch(
                r#"INSERT INTO email_body (email_id, html, text, attachments_json, has_remote_content) VALUES
                     (7, NULL, '', '[{"index":0,"filename":"attachment-1","mime_type":"application/pgp-encrypted","size":10}]', 0),
                     (8, NULL, 'Plain', '[]', 0);"#,
            )
            .unwrap();
    }
    let store = Store::open(&path).unwrap();
    assert!(store.body(7).unwrap().is_none());
    assert!(!store.body(8).unwrap().unwrap().pgp_encrypted);
    std::fs::remove_dir_all(path.parent().unwrap()).ok();
}

#[test]
fn keeps_pgp_messages_until_the_email_goes() {
    let path = fresh_path("pgp-message");
    let store = Store::open(&path).unwrap();
    store
        .write(|transaction| transaction.execute_batch(SEED).storage())
        .unwrap();
    assert_eq!(store.pgp_message(7).unwrap(), None);
    store.save_pgp_message(7, b"raw").unwrap();
    assert_eq!(store.pgp_message(7).unwrap().as_deref(), Some(&b"raw"[..]));

    store
        .write(|transaction| {
            transaction
                .execute("DELETE FROM email WHERE id = 7", [])
                .storage()
        })
        .unwrap();
    assert_eq!(store.pgp_message(7).unwrap(), None);
    std::fs::remove_dir_all(path.parent().unwrap()).ok();
}

#[test]
fn keeps_the_signed_mark_with_the_cached_body() {
    let path = fresh_path("signed-roundtrip");
    let store = Store::open(&path).unwrap();
    store
        .write(|transaction| transaction.execute_batch(SEED).storage())
        .unwrap();
    let body = RenderedBody {
        html: None,
        text: "Signed".into(),
        bcc: Vec::new(),
        has_remote_content: false,
        attachments: Vec::new(),
        unsubscribe: None,
        calendar: None,
        pgp_signed: true,
        pgp_encrypted: false,
    };
    store.save_body(7, &body).unwrap();
    assert!(store.body(7).unwrap().unwrap().pgp_signed);
    std::fs::remove_dir_all(path.parent().unwrap()).ok();
}
