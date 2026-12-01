use super::*;

const SIGNATURE: &str = "-----BEGIN PGP SIGNATURE-----\r\n\r\nabcd\r\n-----END PGP SIGNATURE-----";
const CONTENT: &str = "Content-Type: multipart/mixed; boundary=\"in\"\r\n\r\n\
--in\r\nContent-Type: text/plain\r\n\r\nHello\r\n\
--in\r\nContent-Type: application/pdf; name=\"a.pdf\"\r\nContent-Disposition: attachment\r\n\r\nPDF\r\n\
--in--\r\n";

fn signed(content: &str) -> String {
    format!(
        "From: a@example.com\r\nSubject: s\r\n\
Content-Type: multipart/signed; micalg=pgp-sha256;\r\n protocol=\"application/pgp-signature\"; boundary=\"out\"\r\n\r\n\
preamble\r\n--out\r\n{content}\r\n\
--out\r\nContent-Type: application/pgp-signature; name=\"signature.asc\"\r\n\r\n{SIGNATURE}\r\n\
--out--\r\n"
    )
}

#[test]
fn keeps_the_signed_entity_byte_for_byte() {
    let parts = signed_parts(signed(CONTENT).as_bytes()).unwrap();
    assert_eq!(String::from_utf8(parts.content).unwrap(), CONTENT);
    assert_eq!(String::from_utf8(parts.signature).unwrap(), SIGNATURE);
}

#[test]
fn restores_crlf_line_endings() {
    let raw = signed(CONTENT).replace("\r\n", "\n");
    let parts = signed_parts(raw.as_bytes()).unwrap();
    assert_eq!(String::from_utf8(parts.content).unwrap(), CONTENT);
}

#[test]
fn ignores_a_signed_part_nested_in_a_bigger_message() {
    let inner = signed(CONTENT);
    let inner = inner.split_once("Subject: s\r\n").unwrap().1;
    let raw = format!(
        "Content-Type: multipart/mixed; boundary=\"list\"\r\n\r\n\
--list\r\n{inner}\r\n--list\r\nContent-Type: text/plain\r\n\r\nfooter\r\n--list--\r\n"
    );
    assert_eq!(signed_parts(raw.as_bytes()), None);
}

#[test]
fn ignores_other_protocols_and_plain_mail() {
    let smime = signed(CONTENT).replacen(
        "protocol=\"application/pgp-signature\"",
        "protocol=\"application/pkcs7-signature\"",
        1,
    );
    assert_eq!(signed_parts(smime.as_bytes()), None);
    assert_eq!(signed_parts(b"Subject: s\r\n\r\nHello\r\n"), None);
}

#[test]
fn rendering_marks_signed_mail_and_hides_the_signature() {
    let body = crate::render(signed(CONTENT).as_bytes()).unwrap();
    assert!(body.pgp_signed);
    assert_eq!(body.text.trim(), "Hello");
    let names: Vec<&str> = body
        .attachments
        .iter()
        .map(|attachment| attachment.filename.as_str())
        .collect();
    assert_eq!(names, ["a.pdf"]);
    // the index still reaches the same file
    let index = body.attachments[0].index;
    assert_eq!(
        crate::attachment(signed(CONTENT).as_bytes(), index)
            .unwrap()
            .0,
        "a.pdf"
    );
    assert!(
        !crate::render(b"Subject: s\r\n\r\nHello\r\n")
            .unwrap()
            .pgp_signed
    );
}
