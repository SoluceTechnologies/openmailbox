use mail_model::Address;

use super::*;
use crate::{AttachmentContent, OutgoingMessage, build_canonical_message};

const SIGNATURE: &[u8] = b"-----BEGIN PGP SIGNATURE-----\n\nabcd\n-----END PGP SIGNATURE-----\n";
const ENCRYPTED: &[u8] = b"-----BEGIN PGP MESSAGE-----\n\nwxyz\n-----END PGP MESSAGE-----\n";

fn address(email: &str) -> Address {
    Address {
        name: None,
        email: email.into(),
    }
}

fn built(attachments: Vec<AttachmentContent>, html: Option<&str>) -> Vec<u8> {
    let from = address("alice@example.com");
    build_canonical_message(OutgoingMessage {
        message_id: "new@example.com",
        from: &from,
        to: &[address("bob@example.com")],
        cc: &[],
        bcc: &[],
        subject: "A subject long enough to be folded over more than one line, so it really is folded",
        body_text: "Secret text with trailing spaces   \nand a tab\t\n",
        body_html: html,
        in_reply_to: None,
        references: &[],
        attachments,
        calendar: None,
        draft: false,
    })
    .unwrap()
    .raw
}

fn attachment() -> AttachmentContent {
    AttachmentContent {
        filename: "notes.txt".into(),
        mime_type: "text/plain".into(),
        bytes: b"trailing  \n".to_vec(),
    }
}

#[test]
fn prepares_content_which_survives_transport() {
    for raw in [
        built(vec![], None),
        built(vec![], Some("<p>Secret text </p>")),
        built(vec![attachment()], Some("<p>Secret text</p>")),
    ] {
        let split = split_message(&raw).unwrap();
        let headers = String::from_utf8(split.headers).unwrap();
        let content = String::from_utf8(split.content).unwrap();
        assert!(headers.contains("Subject: "));
        assert!(!headers.to_lowercase().contains("content-"));
        assert!(content.starts_with("Content-"));
        assert!(!content.contains("Subject: "));
        // RFC 3156: 7 bit, CRLF only, no trailing white space
        assert!(content.is_ascii());
        assert!(!content.replace("\r\n", "").contains('\n'));
        for line in content.split("\r\n") {
            assert!(!line.ends_with([' ', '\t']), "trailing space in {line:?}");
        }
    }
}

#[test]
fn hides_the_subject_inside_the_encrypted_part() {
    for raw in [
        built(vec![], None),
        built(vec![attachment()], Some("<p>Hi</p>")),
    ] {
        let plain = split_message(&raw).unwrap();
        let hidden = hide_subject(plain.clone());

        let headers = String::from_utf8(hidden.headers.clone()).unwrap();
        assert!(headers.contains("Subject: [...]\r\n"));
        assert!(!headers.contains("folded"));
        let subject = protected_subject(&hidden.content).unwrap();
        assert!(
            subject.starts_with("A subject long enough") && subject.ends_with("really is folded")
        );
        // the same body and attachments as without
        let before = crate::render(&plain.content).unwrap();
        let after = crate::render(&hidden.content).unwrap();
        assert_eq!(after.text, before.text);
        assert_eq!(after.attachments.len(), before.attachments.len());
        let message = wrap_encrypted(&hidden, ENCRYPTED, "b").unwrap();
        assert!(!String::from_utf8(message).unwrap().contains("folded"));
    }
}

#[test]
fn reads_only_a_subject_marked_as_protected() {
    let forwarded = b"Subject: not protected\r\nContent-Type: text/plain\r\n\r\nx";
    assert_eq!(protected_subject(forwarded), None);
    let thunderbird = b"Content-Type: text/plain; protected-headers=\"v1\"\r\nSubject: =?UTF-8?Q?R=C3=A9union?=\r\n\r\nx";
    assert_eq!(
        protected_subject(thunderbird).as_deref(),
        Some("R\u{e9}union")
    );
}

#[test]
fn signed_messages_keep_the_content_byte_for_byte() {
    let split = split_message(&built(vec![attachment()], Some("<p>Hi</p>"))).unwrap();
    let message = wrap_signed(&split, SIGNATURE, "pgp-sha256", "b0undary").unwrap();

    let parts = crate::signed_parts(&message).unwrap();
    assert_eq!(parts.content, split.content);
    let body = crate::render(&message).unwrap();
    assert!(body.pgp_signed);
    assert!(body.text.contains("Secret text"));
    assert_eq!(body.attachments.len(), 1);
}

#[test]
fn encrypted_messages_hold_nothing_of_the_content() {
    let split = split_message(&built(vec![attachment()], None)).unwrap();
    let message = wrap_encrypted(&split, ENCRYPTED, "b0undary").unwrap();

    let text = String::from_utf8(message.clone()).unwrap();
    assert!(!text.contains("Secret") && !text.contains("notes.txt"));
    assert!(text.contains("Subject: "));
    assert!(crate::render(&message).unwrap().pgp_encrypted);
    assert_eq!(
        crate::encrypted_payload(&message).unwrap(),
        String::from_utf8_lossy(ENCRYPTED)
            .trim()
            .replace('\n', "\r\n")
            .into_bytes()
    );
}

#[test]
fn refuses_anything_but_what_was_asked_of_the_provider() {
    let split = split_message(&built(vec![], None)).unwrap();
    assert!(wrap_encrypted(&split, b"Secret text", "b").is_err());
    assert!(wrap_encrypted(&split, &split.content, "b").is_err());
    assert!(wrap_encrypted(&split, SIGNATURE, "b").is_err());
    assert!(wrap_signed(&split, ENCRYPTED, "pgp-sha256", "b").is_err());
    assert!(wrap_signed(&split, SIGNATURE, "x\r\nBcc: a@b", "b").is_err());
}
