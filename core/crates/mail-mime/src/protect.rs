//! Writing PGP/MIME (RFC 3156). The core prepares the bytes and wraps the result,
//! an OpenPGP app does the signing and encrypting in between.

use mail_model::{Error, Result};

/// A message split around what gets signed or encrypted.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Split {
    /// Header fields of the message itself, each one ending with CRLF.
    pub headers: Vec<u8>,
    /// The MIME entity: its `Content-*` fields, a blank line and the body.
    pub content: Vec<u8>,
}

/// Separates the headers of a built message from its MIME entity.
pub fn split_message(raw: &[u8]) -> Result<Split> {
    let invalid = || Error::InvalidInput("message without a body".into());
    let end = raw
        .windows(4)
        .position(|window| window == b"\r\n\r\n")
        .ok_or_else(invalid)?;
    let (head, body) = (&raw[..end + 2], &raw[end + 4..]);
    let mut headers = Vec::new();
    let mut content = Vec::new();
    let mut in_content = false;
    for line in head.split_inclusive(|&byte| byte == b'\n') {
        // folded lines go where their field went
        if !matches!(line.first(), Some(b' ' | b'\t')) {
            in_content = line.len() >= 8 && line[..8].eq_ignore_ascii_case(b"content-");
        }
        if in_content {
            content.extend_from_slice(line);
        } else {
            headers.extend_from_slice(line);
        }
    }
    content.extend_from_slice(b"\r\n");
    content.extend_from_slice(body);
    Ok(Split { headers, content })
}

/// What the visible subject of a message with an encrypted one says, as Thunderbird writes it.
const HIDDEN_SUBJECT: &str = "[...]";

/// Moves the subject into the part which gets encrypted, marked `protected-headers="v1"`.
/// Only for encryption: signed mail would just lose its subject.
pub fn hide_subject(split: Split) -> Split {
    let mut headers = Vec::new();
    let mut subject = Vec::new();
    let mut in_subject = false;
    for line in split.headers.split_inclusive(|&byte| byte == b'\n') {
        if !matches!(line.first(), Some(b' ' | b'\t')) {
            in_subject = line.len() >= 8 && line[..8].eq_ignore_ascii_case(b"subject:");
        }
        if in_subject {
            subject.extend_from_slice(line);
        } else {
            headers.extend_from_slice(line);
        }
    }
    if subject.is_empty() {
        return Split {
            headers,
            content: split.content,
        };
    }
    headers.extend_from_slice(format!("Subject: {HIDDEN_SUBJECT}\r\n").as_bytes());
    Split {
        headers,
        content: with_protected_headers(&split.content, &subject),
    }
}

/// Adds the parameter to the `Content-Type` of the entity, and the fields before its other ones.
fn with_protected_headers(content: &[u8], fields: &[u8]) -> Vec<u8> {
    let mut out = fields.to_vec();
    let mut in_content_type = false;
    let mut in_head = true;
    for line in content.split_inclusive(|&byte| byte == b'\n') {
        if in_head {
            let folded = matches!(line.first(), Some(b' ' | b'\t'));
            if in_content_type && !folded {
                // the field ended: append to its last line
                out.truncate(out.len() - 2);
                out.extend_from_slice(b";\r\n protected-headers=\"v1\"\r\n");
            }
            if !folded {
                in_content_type =
                    line.len() >= 13 && line[..13].eq_ignore_ascii_case(b"content-type:");
            }
            in_head = line != b"\r\n";
        }
        out.extend_from_slice(line);
    }
    out
}

/// The subject protected inside a decrypted entity, if it has one.
pub fn protected_subject(mime: &[u8]) -> Option<String> {
    let message = crate::charsets::parse(mime)?;
    let marked = message
        .root_part()
        .content_type()?
        .attribute("protected-headers")
        .is_some_and(|version| version.eq_ignore_ascii_case("v1"));
    marked
        .then(|| message.subject().map(str::to_owned))
        .flatten()
}

/// Wraps `content`, byte for byte, and its detached signature into `multipart/signed`.
pub fn wrap_signed(
    split: &Split,
    signature: &[u8],
    micalg: &str,
    boundary: &str,
) -> Result<Vec<u8>> {
    let signature = armored(signature, "SIGNATURE")?;
    let valid_micalg = !micalg.is_empty()
        && micalg
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-');
    if !valid_micalg {
        return Err(Error::InvalidInput("unknown signature algorithm".into()));
    }
    let mut message = split.headers.clone();
    message.extend_from_slice(
        format!(
            "Content-Type: multipart/signed; micalg={micalg};\r\n protocol=\"application/pgp-signature\";\r\n boundary=\"{boundary}\"\r\n\r\n--{boundary}\r\n"
        )
        .as_bytes(),
    );
    message.extend_from_slice(&split.content);
    message.extend_from_slice(
        format!(
            "\r\n--{boundary}\r\nContent-Type: application/pgp-signature; name=\"signature.asc\"\r\nContent-Disposition: attachment; filename=\"signature.asc\"\r\n\r\n{signature}\r\n--{boundary}--\r\n"
        )
        .as_bytes(),
    );
    Ok(message)
}

/// Wraps the encrypted form of the content into `multipart/encrypted`.
/// Nothing of `split.content` ends up in the result.
pub fn wrap_encrypted(split: &Split, encrypted: &[u8], boundary: &str) -> Result<Vec<u8>> {
    let encrypted = armored(encrypted, "MESSAGE")?;
    let mut message = split.headers.clone();
    message.extend_from_slice(
        format!(
            "Content-Type: multipart/encrypted;\r\n protocol=\"application/pgp-encrypted\";\r\n boundary=\"{boundary}\"\r\n\r\n\
--{boundary}\r\nContent-Type: application/pgp-encrypted\r\n\r\nVersion: 1\r\n\
--{boundary}\r\nContent-Type: application/octet-stream; name=\"encrypted.asc\"\r\nContent-Disposition: inline; filename=\"encrypted.asc\"\r\n\r\n{encrypted}\r\n\
--{boundary}--\r\n"
        )
        .as_bytes(),
    );
    Ok(message)
}

/// Checks that the provider returned the armored block asked for, with CRLF line endings.
/// This is what guarantees that plain text is never queued as an encrypted message.
fn armored(bytes: &[u8], kind: &str) -> Result<String> {
    let invalid = || Error::InvalidInput(format!("not an OpenPGP {}", kind.to_lowercase()));
    let text = std::str::from_utf8(bytes).map_err(|_| invalid())?;
    let text = text.trim().replace("\r\n", "\n");
    let begin = format!("-----BEGIN PGP {kind}-----");
    let end = format!("-----END PGP {kind}-----");
    let one_block = text.starts_with(&begin)
        && text.ends_with(&end)
        && text.matches("-----BEGIN ").count() == 1;
    if !one_block || !text.is_ascii() {
        return Err(invalid());
    }
    Ok(text.replace('\n', "\r\n"))
}

#[cfg(test)]
#[path = "../../../tests/mail_mime/protect.rs"]
mod tests;
