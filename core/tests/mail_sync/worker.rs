use super::*;

#[test]
fn only_a_microsoft_mailbox_refusing_smtp_auth_sends_through_graph() {
    let blocked = Error::Server("permanent error (535): 5.7.139 Authentication unsuccessful, SmtpClientAuthentication is disabled for the Mailbox.".into());
    assert!(sends_through_graph(
        mail_model::Authentication::Microsoft,
        &blocked
    ));
    assert!(!sends_through_graph(
        mail_model::Authentication::Google,
        &blocked
    ));
    assert!(!sends_through_graph(
        mail_model::Authentication::Password,
        &blocked
    ));
    assert!(!sends_through_graph(
        mail_model::Authentication::Microsoft,
        &Error::Server("5.7.1 relay denied".into())
    ));
    assert!(!sends_through_graph(
        mail_model::Authentication::Microsoft,
        &Error::Auth
    ));
}

#[test]
fn two_copies_of_a_message_take_different_uids() {
    let mut claimed = HashSet::from([(1, 9)]);
    assert_eq!(newest_unclaimed(1, vec![4, 9], &mut claimed), Some(4));
    assert_eq!(newest_unclaimed(1, vec![4, 9], &mut claimed), None);
    assert_eq!(newest_unclaimed(2, vec![4, 9], &mut claimed), Some(9));
}

#[test]
fn a_summary_shows_the_preview_the_server_made() {
    let message = fetched_message(proto_imap::FetchedSummary {
        uid: 7,
        flags: Default::default(),
        internal_date: None,
        size: 2900,
        header: b"Subject: Hi\r\nContent-Type: text/html\r\n\r\n".to_vec(),
        text: Vec::new(),
        preview: Some("Lunch\r\n at noon?".into()),
    });
    assert_eq!(message.headers.preview.as_deref(), Some("Lunch at noon?"));
    assert_eq!(message.headers.subject.as_deref(), Some("Hi"));
}

#[test]
fn a_server_error_drops_the_connection_like_a_network_error() {
    assert!(breaks_connection(&Error::Server(
        "BAD No mailbox selected".into()
    )));
    assert!(breaks_connection(&Error::Network("connection lost".into())));
    assert!(breaks_connection(&Error::Auth));
    assert!(!breaks_connection(&Error::NotFound));
    assert!(!breaks_connection(&Error::Storage("disk full".into())));
}

#[test]
fn the_idle_disconnect_counts_from_the_last_imap_exchange() {
    let used_at = 1_000_000;
    assert_eq!(
        idle_disconnect_delay(used_at, used_at),
        CONNECTION_IDLE_TIMEOUT
    );
    assert_eq!(
        idle_disconnect_delay(used_at, used_at + 4 * 60 * 1000),
        Duration::from_secs(60)
    );
    assert_eq!(
        idle_disconnect_delay(used_at, used_at + 6 * 60 * 1000),
        Duration::ZERO
    );
}

#[test]
fn a_flag_change_the_server_refused_is_retried_for_about_a_minute() {
    let refused = Error::Server("NO [UNAVAILABLE] Temporary System Error".into());
    let mark_read = Operation::SetKeywords {
        email_ids: vec![1],
        add: vec![mail_model::Keyword::Seen],
        remove: vec![],
    };
    assert!(!gives_up(&mark_read, &refused, 1));
    assert!(!gives_up(&mark_read, &refused, 5));
    assert!(gives_up(&mark_read, &refused, 6));
    assert_eq!((1..6).map(operations::backoff_ms).sum::<i64>(), 62_000);
    assert!(!gives_up(
        &mark_read,
        &Error::Network("connection lost".into()),
        MAX_ATTEMPTS - 1
    ));
    assert!(gives_up(&mark_read, &Error::NotFound, 1));
    assert!(gives_up(
        &mark_read,
        &Error::InvalidInput("no such keyword".into()),
        1
    ));
    assert!(gives_up(
        &Operation::Delete { sources: vec![] },
        &refused,
        1
    ));
    assert!(gives_up(
        &Operation::Move {
            sources: vec![],
            target_mailbox_id: 2
        },
        &refused,
        1
    ));
    assert!(gives_up(
        &Operation::Send {
            raw: String::new(),
            envelope_from: "alice@example.com".into(),
            recipients: vec!["bob@example.com".into()]
        },
        &refused,
        1
    ));
    assert!(gives_up(
        &Operation::AppendSent { raw: String::new() },
        &refused,
        1
    ));
}
