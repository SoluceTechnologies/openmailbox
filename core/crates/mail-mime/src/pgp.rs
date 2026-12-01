//! PGP/MIME signed messages (RFC 3156). The check itself happens outside the core.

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
