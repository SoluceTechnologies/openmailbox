//! PGP/MIME signed and encrypted messages (RFC 3156). Checking and decrypting happen outside the core.

use mail_parser::{Message, MessageParser, MessagePart};

const PROTOCOL: &str = "application/pgp-signature";

/// What an OpenPGP provider needs to check a signed message.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SignedParts {
    /// The signed MIME entity, byte for byte, with CRLF line endings.
    pub content: Vec<u8>,
    pub signature: Vec<u8>,
}

/// The content and signature parts of a message whose top level is PGP signed.
///
/// Only the top level counts: a signed part nested in a bigger message, such as the footer a
/// mailing list wraps around it, must not make the whole message look signed.
pub(crate) fn signed_children<'m>(
    message: &'m Message<'_>,
) -> Option<(MessagePart<'m>, MessagePart<'m>)> {
    let root = message.root_part();
    let content_type = root.content_type()?;
    let is_signed = content_type.ctype().eq_ignore_ascii_case("multipart")
        && content_type
            .subtype()
            .is_some_and(|subtype| subtype.eq_ignore_ascii_case("signed"))
        && content_type
            .attribute("protocol")
            .is_some_and(|protocol| protocol.eq_ignore_ascii_case(PROTOCOL));
    if !is_signed {
        return None;
    }
    let mut children = root.children();
    let (content, signature) = (children.next()?, children.next()?);
    (children.next().is_none() && signature.is_content_type("application", "pgp-signature"))
        .then_some((content, signature))
}

/// The version and payload parts of a message whose top level is PGP encrypted.
///
/// Only the top level counts: decrypting a part nested next to other content would let that
/// content read the plain text back.
pub(crate) fn encrypted_children<'m>(
    message: &'m Message<'_>,
) -> Option<(MessagePart<'m>, MessagePart<'m>)> {
    let root = message.root_part();
    let content_type = root.content_type()?;
    let is_encrypted = content_type.ctype().eq_ignore_ascii_case("multipart")
        && content_type
            .subtype()
            .is_some_and(|subtype| subtype.eq_ignore_ascii_case("encrypted"))
        && content_type
            .attribute("protocol")
            .is_some_and(|protocol| protocol.eq_ignore_ascii_case("application/pgp-encrypted"));
    if !is_encrypted {
        return None;
    }
    let mut children = root.children();
    let (version, payload) = (children.next()?, children.next()?);
    (children.next().is_none() && version.is_content_type("application", "pgp-encrypted"))
        .then_some((version, payload))
}

/// The OpenPGP data of an encrypted message.
pub fn encrypted_payload(raw: &[u8]) -> Option<Vec<u8>> {
    let message = MessageParser::default().parse(raw)?;
    let (_, payload) = encrypted_children(&message)?;
    Some(payload.decoded().into_owned())
}

/// Whether the header of a message says it is PGP signed or encrypted, before downloading it.
pub fn is_pgp_header(header: &[u8]) -> bool {
    let Some(message) = MessageParser::default().parse(header) else {
        return false;
    };
    let Some(content_type) = message.root_part().content_type() else {
        return false;
    };
    let is = |subtype: &str, protocol: &str| {
        content_type.ctype().eq_ignore_ascii_case("multipart")
            && content_type
                .subtype()
                .is_some_and(|found| found.eq_ignore_ascii_case(subtype))
            && content_type
                .attribute("protocol")
                .is_some_and(|found| found.eq_ignore_ascii_case(protocol))
    };
    is("signed", PROTOCOL) || is("encrypted", "application/pgp-encrypted")
}

pub fn signed_parts(raw: &[u8]) -> Option<SignedParts> {
    // parsed from the original bytes: repairing headers would change what was signed
    let message = MessageParser::default().parse(raw)?;
    let (content, signature) = signed_children(&message)?;
    let content = message
        .raw()
        .get(content.offset_header() as usize..content.offset_end() as usize)?;
    Some(SignedParts {
        content: with_crlf(content),
        signature: signature.decoded().into_owned(),
    })
}

fn with_crlf(bytes: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(bytes.len());
    let mut previous = 0;
    for &byte in bytes {
        if byte == b'\n' && previous != b'\r' {
            out.push(b'\r');
        }
        out.push(byte);
        previous = byte;
    }
    out
}

#[cfg(test)]
#[path = "../../../tests/mail_mime/pgp.rs"]
mod tests;
