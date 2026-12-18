use mail_model::{Authentication, Error, Security, ServerConfig, ServerEndpoint, ServerKind};

use super::ACCOUNT_COLOR_COUNT;

use crate::Store;
use crate::test_support::{account, store};

#[test]
fn an_address_is_known_whatever_its_case() {
    let (store, directory) = store();
    store.insert_account(&account("alice")).unwrap();
    assert!(store.has_account_for("ALICE@example.com").unwrap());
    assert!(!store.has_account_for("bob@example.com").unwrap());
    std::fs::remove_dir_all(directory).ok();
}

#[test]
fn an_account_keeps_its_oauth_server() {
    let (store, directory) = store();
    let mut server = account("s");
    server.authentication = Authentication::Server;
    server.oauth_server = Some(mail_model::OAuthServer {
        issuer: "https://mail.example.org".into(),
        authorization_endpoint: "https://mail.example.org/login".into(),
        token_endpoint: "https://mail.example.org/auth/token".into(),
        client_id: "swc1.abc".into(),
    });
    store.insert_account(&server).unwrap();
    store.insert_account(&account("p")).unwrap();
    let stored = store.account("s").unwrap();
    assert_eq!(stored.authentication, Authentication::Server);
    assert_eq!(stored.oauth_server, server.oauth_server);
    assert_eq!(store.account("p").unwrap().oauth_server, None);
    std::fs::remove_dir_all(directory).ok();
}

#[test]
fn an_account_keeps_its_outgoing_username() {
    let (store, directory) = store();
    let mut separate = account("s");
    separate.smtp_username = Some("s-smtp".into());
    store.insert_account(&separate).unwrap();
    store.insert_account(&account("p")).unwrap();
    assert_eq!(
        store.account("s").unwrap().smtp_username.as_deref(),
        Some("s-smtp")
    );
    assert_eq!(store.account("p").unwrap().smtp_username, None);
    std::fs::remove_dir_all(directory).ok();
}

#[test]
fn an_account_keeps_how_it_signs_in() {
    let (store, directory) = store();
    let mut microsoft = account("m");
    microsoft.authentication = Authentication::Microsoft;
    store.insert_account(&microsoft).unwrap();
    store.insert_account(&account("p")).unwrap();
    assert_eq!(
        store.account("m").unwrap().authentication,
        Authentication::Microsoft
    );
    assert_eq!(
        store.account("p").unwrap().authentication,
        Authentication::Password
    );
    std::fs::remove_dir_all(directory).ok();
}

#[test]
fn a_new_account_gets_a_color_no_other_account_has() {
    let (store, directory) = store();
    for index in 0..ACCOUNT_COLOR_COUNT {
        let color = store.next_account_color().unwrap();
        assert!(color < ACCOUNT_COLOR_COUNT);
        let mut next = account(&format!("a{index}"));
        next.color = color;
        store.insert_account(&next).unwrap();
    }
    let mut colors: Vec<u32> = store
        .list_accounts()
        .unwrap()
        .iter()
        .map(|account| account.color)
        .collect();
    colors.sort();
    assert_eq!(colors, (0..ACCOUNT_COLOR_COUNT).collect::<Vec<_>>());
    std::fs::remove_dir_all(directory).ok();
}

#[test]
fn a_removed_account_gives_its_color_back() {
    let (store, directory) = store();
    for index in 0..ACCOUNT_COLOR_COUNT {
        let mut next = account(&format!("a{index}"));
        next.color = index;
        store.insert_account(&next).unwrap();
    }
    store.delete_account("a5").unwrap();
    assert_eq!(store.next_account_color().unwrap(), 5);
    std::fs::remove_dir_all(directory).ok();
}

#[test]
fn an_account_keeps_the_color_chosen_for_it() {
    let (store, directory) = store();
    store.insert_account(&account("a")).unwrap();
    store.set_account_color("a", 7).unwrap();
    assert_eq!(store.account("a").unwrap().color, 7);
    store
        .set_account_color("a", ACCOUNT_COLOR_COUNT + 2)
        .unwrap();
    assert_eq!(store.account("a").unwrap().color, 2);
    std::fs::remove_dir_all(directory).ok();
}

#[test]
fn an_account_takes_new_server_settings() {
    let (store, directory) = store();
    store.insert_account(&account("a")).unwrap();
    let servers = ServerConfig {
        imap: ServerEndpoint {
            host: "mail.example.org".into(),
            port: 143,
            security: Security::StartTls,
            trusted_certificate: None,
        },
        smtp: ServerEndpoint {
            host: "smtp.example.org".into(),
            port: 587,
            security: Security::StartTls,
            trusted_certificate: None,
        },
        username: "a@example.org".into(),
        smtp_username: Some("a-smtp".into()),
    };
    store.update_servers("a", &servers).unwrap();
    let stored = store.account("a").unwrap();
    assert_eq!(stored.imap, servers.imap);
    assert_eq!(stored.smtp, servers.smtp);
    assert_eq!(stored.username, "a@example.org");
    assert_eq!(stored.smtp_username.as_deref(), Some("a-smtp"));
    assert_eq!(stored.email, "a@example.com");
    std::fs::remove_dir_all(directory).ok();
}

const IMAP_PIN: &str = "aa11aa11aa11aa11aa11aa11aa11aa11aa11aa11aa11aa11aa11aa11aa11aa11";
const SMTP_PIN: &str = "bb22bb22bb22bb22bb22bb22bb22bb22bb22bb22bb22bb22bb22bb22bb22bb22";

#[test]
fn trusted_certificates_survive_a_reload() {
    let (store, directory) = store();
    let mut pinned = account("a");
    pinned.imap.trusted_certificate = Some(IMAP_PIN.into());
    store.insert_account(&pinned).unwrap();
    drop(store);
    let reopened = Store::open(&directory.join("mail.db")).unwrap();
    let stored = reopened.account("a").unwrap();
    assert_eq!(stored.imap.trusted_certificate.as_deref(), Some(IMAP_PIN));
    assert_eq!(stored.smtp.trusted_certificate, None);
    assert_eq!(
        reopened.list_accounts().unwrap()[0]
            .imap
            .trusted_certificate
            .as_deref(),
        Some(IMAP_PIN)
    );
    std::fs::remove_dir_all(directory).ok();
}

#[test]
fn set_trusted_certificate_updates_one_server() {
    let (store, directory) = store();
    let mut pinned = account("a");
    pinned.imap.trusted_certificate = Some(IMAP_PIN.into());
    store.insert_account(&pinned).unwrap();
    store
        .set_trusted_certificate("a", ServerKind::Smtp, Some(SMTP_PIN))
        .unwrap();
    let stored = store.account("a").unwrap();
    assert_eq!(stored.imap.trusted_certificate.as_deref(), Some(IMAP_PIN));
    assert_eq!(stored.smtp.trusted_certificate.as_deref(), Some(SMTP_PIN));
    store
        .set_trusted_certificate("a", ServerKind::Imap, None)
        .unwrap();
    let cleared = store.account("a").unwrap();
    assert_eq!(cleared.imap.trusted_certificate, None);
    assert_eq!(cleared.smtp.trusted_certificate.as_deref(), Some(SMTP_PIN));
    std::fs::remove_dir_all(directory).ok();
}

#[test]
fn update_servers_replaces_the_pins() {
    let (store, directory) = store();
    let mut pinned = account("a");
    pinned.imap.trusted_certificate = Some(IMAP_PIN.into());
    pinned.smtp.trusted_certificate = Some(SMTP_PIN.into());
    store.insert_account(&pinned).unwrap();
    let servers = ServerConfig {
        imap: account("a").imap,
        smtp: account("a").smtp,
        username: "a".into(),
        smtp_username: None,
    };
    store.update_servers("a", &servers).unwrap();
    let stored = store.account("a").unwrap();
    assert_eq!(stored.imap.trusted_certificate, None);
    assert_eq!(stored.smtp.trusted_certificate, None);
    std::fs::remove_dir_all(directory).ok();
}

#[test]
fn update_servers_keeps_the_submitted_pins() {
    let (store, directory) = store();
    store.insert_account(&account("a")).unwrap();
    let mut servers = ServerConfig {
        imap: account("a").imap,
        smtp: account("a").smtp,
        username: "a".into(),
        smtp_username: None,
    };
    servers.imap.trusted_certificate = Some(IMAP_PIN.into());
    servers.smtp.trusted_certificate = Some(SMTP_PIN.into());
    store.update_servers("a", &servers).unwrap();
    let stored = store.account("a").unwrap();
    assert_eq!(stored.imap.trusted_certificate.as_deref(), Some(IMAP_PIN));
    assert_eq!(stored.smtp.trusted_certificate.as_deref(), Some(SMTP_PIN));
    std::fs::remove_dir_all(directory).ok();
}

#[test]
fn set_trusted_certificate_of_an_unknown_account_is_not_found() {
    let (store, directory) = store();
    let result = store.set_trusted_certificate("missing", ServerKind::Imap, Some(IMAP_PIN));
    assert!(matches!(result, Err(Error::NotFound)));
    std::fs::remove_dir_all(directory).ok();
}
