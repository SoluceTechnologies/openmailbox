use std::collections::HashSet;
use std::sync::LazyLock;

use base64::Engine;
use lettre::address::Envelope;
use lettre::message::header::{ContentTransferEncoding, ContentType};
use lettre::message::{
    Attachment as LettreAttachment, Body, Mailbox as LettreMailbox, MessageBuilder, MultiPart,
    SinglePart,
};
use mail_model::{
    Address, Attachment, Error, ParsedHeaders, RenderedBody, Result, SavedMessage, SendingSignals,
    Unsubscribe,
};
use mail_parser::{AddressList, HeaderForm, Message, MessagePart};

mod charsets;
mod code_pages;
mod images;
mod pgp;
mod protect;
mod tnef;

pub use images::readable_png;
pub use pgp::{SignedParts, encrypted_payload, is_pgp_header, signed_parts};
pub use protect::{
    Split, hide_subject, protected_subject, split_message, wrap_encrypted, wrap_signed,
};

const PREVIEW_LENGTH: usize = 180;
const INLINE_IMAGE_LIMIT: usize = 2 * 1024 * 1024;

static SANITIZER: LazyLock<ammonia::Builder<'static>> = LazyLock::new(|| {
    let mut builder = ammonia::Builder::default();
    builder
        .add_tags(["style", "center", "font", "span", "div"])
        .rm_clean_content_tags(["style"])
        .add_clean_content_tags(["title"])
        .add_generic_attributes([
            "style",
            "class",
            "id",
            "align",
            "valign",
            "width",
            "height",
            "bgcolor",
            "color",
            "border",
            "cellpadding",
            "cellspacing",
            "dir",
            "face",
            "size",
            "background",
        ])
        .add_url_schemes(["cid", "data"])
        .url_relative(ammonia::UrlRelative::Deny)
        .link_rel(Some("noopener noreferrer"));
    builder
});

pub fn parse_summary(header: &[u8], partial_text: &[u8]) -> ParsedHeaders {
    let mut raw = Vec::with_capacity(header.len() + partial_text.len() + 2);
    raw.extend_from_slice(header);
    if !header.ends_with(b"\r\n\r\n") && !header.ends_with(b"\n\n") {
        raw.extend_from_slice(b"\r\n");
    }
    raw.extend_from_slice(partial_text);
    let Some(message) = charsets::parse(&raw) else {
        return ParsedHeaders::default();
    };
    let is_mixed = message.content_type().is_some_and(|content_type| {
        content_type.ctype().eq_ignore_ascii_case("multipart")
            && content_type
                .subtype()
                .is_some_and(|subtype| subtype.eq_ignore_ascii_case("mixed"))
    });
    ParsedHeaders {
        message_id: message.message_id().map(str::to_owned),
        in_reply_to: message
            .in_reply_to()
            .and_then(|ids| ids.first().map(str::to_owned)),
        references: message
            .references()
            .map(|ids| ids.iter().map(str::to_owned).collect())
            .unwrap_or_default(),
        subject: message.subject().map(str::to_owned),
        from: addresses(message.from()),
        to: addresses(message.to()),
        cc: addresses(message.cc()),
        reply_to: addresses(message.reply_to()),
        date: message.date().map(|date| date.to_timestamp() * 1000),
        has_attachment: is_mixed || (!partial_text.is_empty() && message.has_attachments()),
        preview: message.body_preview(PREVIEW_LENGTH * 2).map(|preview| {
            normalize_whitespace(preview.trim_end_matches('\u{fffd}'), PREVIEW_LENGTH)
        }),
        signals: sending_signals(&message),
        original_sender: original_sender(&message),
    }
}

const ORIGINAL_SENDER_HEADERS: &[&str] =
    &["X-SimpleLogin-Original-From", "X-AnonAddy-Original-Sender"];

fn original_sender(message: &Message) -> Option<String> {
    ORIGINAL_SENDER_HEADERS.iter().find_map(|name| {
        let parsed = message
            .headers()
            .get(*name)?
            .parse_as(HeaderForm::Addresses);
        addresses(parsed.value().as_address())
            .into_iter()
            .next()
            .map(|address| address.email)
    })
}

const MARKETING_MAILERS: &[&str] = &[
    "mailchimp",
    "sendinblue",
    "brevo",
    "klaviyo",
    "hubspot",
    "exacttarget",
    "salesforce",
    "campaign monitor",
    "emarsys",
    "selligent",
    "sarbacane",
    "mailerlite",
    "constant contact",
    "acoustic",
    "mailjet campaign",
];

const CAMPAIGN_HEADERS: &[&str] = &[
    "X-CSA-Complaints",
    "X-Campaign",
    "X-CampaignID",
    "X-Mailin-Campaign",
    "X-Mailjet-Campaign",
];

fn sending_signals(message: &Message) -> SendingSignals {
    let headers = message.headers();
    let text = |name: &str| {
        headers
            .value(name)
            .and_then(|value| value.as_text().map(str::to_ascii_lowercase))
    };
    let precedence = text("Precedence").unwrap_or_default();
    let auto_submitted = text("Auto-Submitted").unwrap_or_default();
    let mailer = text("X-Mailer").unwrap_or_default();
    SendingSignals {
        bulk: message.list_unsubscribe().is_some()
            || headers.contains("List-Id")
            || ["bulk", "list", "junk"].contains(&precedence.trim()),
        automated: (!auto_submitted.is_empty() && auto_submitted.trim() != "no")
            || precedence.trim() == "auto_reply"
            || headers.contains("X-Auto-Response-Suppress"),
        marketing: CAMPAIGN_HEADERS.iter().any(|name| headers.contains(*name))
            || MARKETING_MAILERS
                .iter()
                .any(|platform| mailer.contains(platform)),
        one_click: text("List-Unsubscribe-Post").is_some_and(|value| value.contains("one-click")),
    }
}

fn addresses(list: Option<AddressList>) -> Vec<Address> {
    list.map(|list| {
        list.mailboxes()
            .filter_map(|mailbox| {
                Some(Address {
                    name: mailbox
                        .name()
                        .map(str::to_owned)
                        .filter(|name| !name.trim().is_empty()),
                    email: mailbox.address()?.to_owned(),
                })
            })
            .collect()
    })
    .unwrap_or_default()
}

pub fn server_preview(text: &str) -> Option<String> {
    Some(normalize_whitespace(text, PREVIEW_LENGTH)).filter(|preview| !preview.is_empty())
}

fn normalize_whitespace(text: &str, max_characters: usize) -> String {
    text.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(max_characters)
        .collect()
}

pub fn with_bcc_header(raw: &[u8], recipients: &[String]) -> Vec<u8> {
    let visible: HashSet<String> = charsets::parse(raw)
        .map(|message| {
            addresses(message.to())
                .into_iter()
                .chain(addresses(message.cc()))
                .map(|address| address.email.to_lowercase())
                .collect()
        })
        .unwrap_or_default();
    let hidden: Vec<&str> = recipients
        .iter()
        .filter(|recipient| !visible.contains(&recipient.to_lowercase()))
        .map(String::as_str)
        .collect();
    if hidden.is_empty() {
        return raw.to_vec();
    }
    let mut with_header = format!("Bcc: {}\r\n", hidden.join(", ")).into_bytes();
    with_header.extend_from_slice(raw);
    with_header
}

pub fn render(raw: &[u8]) -> Result<RenderedBody> {
    let message = charsets::parse(raw).ok_or_else(|| Error::Server("unreadable message".into()))?;
    if pgp::encrypted_children(&message).is_some() {
        // nothing to show until an OpenPGP app has decrypted it
        return Ok(RenderedBody {
            html: None,
            text: String::new(),
            bcc: addresses(message.bcc()),
            has_remote_content: false,
            attachments: Vec::new(),
            unsubscribe: unsubscribe(&message),
            calendar: None,
            pgp_signed: false,
            pgp_encrypted: true,
        });
    }
    let has_html = message
        .html_body()
        .any(|part| part.is_content_type("text", "html"));
    let text = message.text_bodies().collect::<Vec<_>>().join("\n");
    let mut inline_content_ids = HashSet::new();
    let html = has_html.then(|| {
        let joined = message.html_bodies().collect::<Vec<_>>().join("\n");
        let sanitized = SANITIZER.clean(&joined).to_string();
        embed_inline_images(&message, sanitized, &mut inline_content_ids)
    });
    let has_remote_content = html.as_deref().is_some_and(references_remote_content);
    let signature = pgp::signed_children(&message).map(|(_, signature)| signature.offset_header());
    let attachments = message
        .attachments()
        .enumerate()
        .filter(|(_, part)| {
            Some(part.offset_header()) != signature
                && !part
                    .content_id()
                    .is_some_and(|content_id| inline_content_ids.contains(content_id))
        })
        .map(|(index, part)| {
            let filename = attachment_filename(&part, index);
            Attachment {
                index: index as u32,
                mime_type: attachment_mime_type(&part, &filename),
                filename,
                size: part.decoded_len() as u64,
            }
        })
        .collect();
    Ok(RenderedBody {
        html,
        text,
        bcc: addresses(message.bcc()),
        has_remote_content,
        attachments,
        unsubscribe: unsubscribe(&message),
        calendar: calendar(&message),
        pgp_signed: signature.is_some(),
        pgp_encrypted: false,
    })
}

fn calendar(message: &Message) -> Option<String> {
    let inline = message
        .parts()
        .find(|part| part.is_content_type("text", "calendar"));
    let attached = || {
        message.attachments().find(|part| {
            part.is_content_type("application", "ics")
                || part
                    .attachment_name()
                    .is_some_and(|name| name.to_ascii_lowercase().ends_with(".ics"))
        })
    };
    let part = inline.or_else(attached)?;
    Some(match part.text() {
        Some(text) => text.into_owned(),
        None => String::from_utf8_lossy(&part.decoded()).into_owned(),
    })
}

fn unsubscribe(message: &Message) -> Option<Unsubscribe> {
    let list = message.list_unsubscribe()?;
    let targets: Vec<&str> = list
        .mailboxes()
        .filter_map(|mailbox| mailbox.address())
        .collect();
    let https_url = targets
        .iter()
        .find(|target| target.to_ascii_lowercase().starts_with("https://"))
        .map(|target| (*target).to_owned());
    let mailto = targets
        .iter()
        .find(|target| target.to_ascii_lowercase().starts_with("mailto:"))
        .map(|target| (*target).to_owned());
    if https_url.is_none() && mailto.is_none() {
        return None;
    }
    let one_click = https_url.is_some()
        && message
            .headers()
            .get("List-Unsubscribe-Post")
            .is_some_and(|post| {
                String::from_utf8_lossy(post.raw_value()).contains("List-Unsubscribe=One-Click")
            });
    Some(Unsubscribe {
        https_url,
        mailto,
        one_click,
    })
}

fn embed_inline_images(
    message: &Message,
    mut html: String,
    inline_content_ids: &mut HashSet<String>,
) -> String {
    for part in message.attachments() {
        let Some(content_id) = part.content_id() else {
            continue;
        };
        let reference = format!("cid:{content_id}");
        if !html.contains(&reference) || part.decoded_len() > INLINE_IMAGE_LIMIT {
            continue;
        }
        let Some(content_type) = part.content_type() else {
            continue;
        };
        if !content_type.ctype().eq_ignore_ascii_case("image") {
            continue;
        }
        let decoded = part.decoded();
        let (mime_type, bytes) = match readable_png(&decoded) {
            Some(png) => ("image/png".to_owned(), png),
            None => (
                format!("image/{}", content_type.subtype().unwrap_or("png")),
                decoded.into_owned(),
            ),
        };
        let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
        html = html.replace(&reference, &format!("data:{mime_type};base64,{encoded}"));
        inline_content_ids.insert(content_id.to_owned());
    }
    html
}

fn references_remote_content(html: &str) -> bool {
    let lowercase = html.to_ascii_lowercase();
    [
        "src=\"http",
        "src='http",
        "url(http",
        "url(\"http",
        "url('http",
        "background=\"http",
        "srcset=\"http",
    ]
    .iter()
    .any(|pattern| lowercase.contains(pattern))
}

fn attachment_filename(part: &MessagePart, index: usize) -> String {
    if let Some(name) = part.attachment_name() {
        return name.to_owned();
    }
    match part.nested() {
        Some(nested) => {
            let subject = nested
                .subject()
                .map(str::trim)
                .filter(|subject| !subject.is_empty())
                .unwrap_or("message");
            format!("{}.eml", subject.replace(['/', '\\'], "-"))
        }
        None if part.is_content_type("text", "calendar") => "invite.ics".to_owned(),
        None => format!("attachment-{}", index + 1),
    }
}

fn attachment_mime_type(part: &MessagePart, filename: &str) -> String {
    let declared = part
        .content_type()
        .map(|content_type| match content_type.subtype() {
            Some(subtype) => format!("{}/{}", content_type.ctype(), subtype),
            None => content_type.ctype().to_owned(),
        })
        .unwrap_or_else(|| "application/octet-stream".into())
        .to_ascii_lowercase();
    if declared == "application/octet-stream" && filename.to_ascii_lowercase().ends_with(".eml") {
        return "message/rfc822".into();
    }
    declared
}

pub fn attachment(raw: &[u8], index: u32) -> Option<(String, Vec<u8>)> {
    if let Some(tnef) = tnef::read(raw) {
        let file = tnef.files.into_iter().nth(index as usize)?;
        return Some((file.filename, file.data));
    }
    let message = charsets::parse(raw)?;
    let part = message.attachments().nth(index as usize)?;
    Some((
        attachment_filename(&part, index as usize),
        part.decoded().into_owned(),
    ))
}

pub fn read_message(raw: &[u8]) -> Result<SavedMessage> {
    if let Some(tnef) = tnef::read(raw) {
        return tnef_message(tnef);
    }
    let headers = parse_summary(raw, b"");
    Ok(SavedMessage {
        subject: headers.subject.unwrap_or_default(),
        from: headers.from,
        to: headers.to,
        cc: headers.cc,
        date: headers.date,
        body: render(raw)?,
    })
}

fn tnef_message(tnef: tnef::Tnef) -> Result<SavedMessage> {
    if tnef.files.is_empty() {
        return Err(Error::NotFound);
    }
    let attachments = tnef
        .files
        .into_iter()
        .enumerate()
        .map(|(index, file)| Attachment {
            index: index as u32,
            mime_type: file
                .mime_type
                .unwrap_or_else(|| tnef::guessed_mime_type(&file.filename).to_owned()),
            size: file.data.len() as u64,
            filename: file.filename,
        })
        .collect();
    Ok(SavedMessage {
        subject: tnef.subject.unwrap_or_default(),
        from: Vec::new(),
        to: Vec::new(),
        cc: Vec::new(),
        date: None,
        body: RenderedBody {
            html: None,
            text: String::new(),
            bcc: Vec::new(),
            has_remote_content: false,
            attachments,
            unsubscribe: None,
            calendar: None,
            pgp_signed: false,
            pgp_encrypted: false,
        },
    })
}

pub struct OutgoingMessage<'a> {
    pub message_id: &'a str,
    pub from: &'a Address,
    pub to: &'a [Address],
    pub cc: &'a [Address],
    pub bcc: &'a [Address],
    pub subject: &'a str,
    pub body_text: &'a str,
    pub body_html: Option<&'a str>,
    pub in_reply_to: Option<&'a str>,
    pub references: &'a [String],
    pub attachments: Vec<AttachmentContent>,
    pub calendar: Option<&'a str>,
    pub draft: bool,
}

pub struct AttachmentContent {
    pub filename: String,
    pub mime_type: String,
    pub bytes: Vec<u8>,
}

pub struct BuiltMessage {
    pub raw: Vec<u8>,
    pub envelope_from: String,
    pub recipients: Vec<String>,
}

fn alternative_body(
    text: &str,
    html: Option<&str>,
    calendar: Option<&str>,
    canonical: bool,
) -> Result<Option<MultiPart>> {
    let Some(calendar) = calendar else {
        return Ok(html.map(|html| {
            MultiPart::alternative()
                .singlepart(text_part(ContentType::TEXT_PLAIN, text, canonical))
                .singlepart(text_part(ContentType::TEXT_HTML, html, canonical))
        }));
    };
    let method = calendar
        .lines()
        .find_map(|line| line.strip_prefix("METHOD:"))
        .map(str::trim)
        .filter(|method| !method.is_empty())
        .unwrap_or("REQUEST");
    let content_type =
        ContentType::parse(&format!("text/calendar; charset=UTF-8; method={method}"))
            .map_err(|error| Error::InvalidInput(error.to_string()))?;
    let mut alternative =
        MultiPart::alternative().singlepart(text_part(ContentType::TEXT_PLAIN, text, canonical));
    if let Some(html) = html {
        alternative = alternative.singlepart(text_part(ContentType::TEXT_HTML, html, canonical));
    }
    Ok(Some(alternative.singlepart(text_part(
        content_type,
        calendar,
        canonical,
    ))))
}

/// `canonical` text is quoted-printable whatever it holds: 7 bit text would keep trailing
/// white space, which a signature doesn't survive (RFC 3156).
fn text_part(content_type: ContentType, text: &str, canonical: bool) -> SinglePart {
    let builder = SinglePart::builder().header(content_type);
    match canonical {
        true => builder.body(encoded(
            text.as_bytes().to_vec(),
            ContentTransferEncoding::QuotedPrintable,
        )),
        false => builder.body(text.to_owned()),
    }
}

fn encoded(bytes: Vec<u8>, encoding: ContentTransferEncoding) -> Body {
    // these two encodings accept any input
    Body::new_with_encoding(bytes, encoding).expect("quoted-printable and base64 take anything")
}

pub fn build_message(outgoing: OutgoingMessage) -> Result<BuiltMessage> {
    build(outgoing, false)
}

/// A message whose MIME entity can be signed or encrypted.
pub fn build_canonical_message(outgoing: OutgoingMessage) -> Result<BuiltMessage> {
    build(outgoing, true)
}

fn build(outgoing: OutgoingMessage, canonical: bool) -> Result<BuiltMessage> {
    let from = mailbox(outgoing.from)?;
    let mut builder = MessageBuilder::new()
        .from(from.clone())
        .subject(outgoing.subject)
        .message_id(Some(format!("<{}>", outgoing.message_id)));
    if outgoing.draft {
        builder = builder.keep_bcc().envelope(
            Envelope::new(Some(from.email.clone()), vec![from.email])
                .map_err(|error| Error::InvalidInput(error.to_string()))?,
        );
    }
    for address in outgoing.to {
        builder = builder.to(mailbox(address)?);
    }
    for address in outgoing.cc {
        builder = builder.cc(mailbox(address)?);
    }
    for address in outgoing.bcc {
        builder = builder.bcc(mailbox(address)?);
    }
    if let Some(in_reply_to) = outgoing.in_reply_to {
        builder = builder.in_reply_to(format!("<{in_reply_to}>"));
    }
    if !outgoing.references.is_empty() {
        let references = outgoing
            .references
            .iter()
            .map(|id| format!("<{id}>"))
            .collect::<Vec<_>>()
            .join(" ");
        builder = builder.references(references);
    }
    let text = outgoing.body_text.to_owned();
    let alternative = alternative_body(&text, outgoing.body_html, outgoing.calendar, canonical)?;
    let message = if outgoing.attachments.is_empty() {
        match alternative {
            Some(alternative) => builder.multipart(alternative),
            None if canonical => {
                builder.singlepart(text_part(ContentType::TEXT_PLAIN, &text, canonical))
            }
            None => builder.header(ContentType::TEXT_PLAIN).body(text),
        }
    } else {
        let body = match alternative {
            Some(alternative) => MultiPart::mixed().multipart(alternative),
            None => {
                MultiPart::mixed().singlepart(text_part(ContentType::TEXT_PLAIN, &text, canonical))
            }
        };
        let parts = outgoing
            .attachments
            .into_iter()
            .fold(body, |parts, attachment| {
                let content_type = ContentType::parse(&attachment.mime_type)
                    .unwrap_or_else(|_| ContentType::parse("application/octet-stream").unwrap());
                let part = LettreAttachment::new(attachment.filename);
                parts.singlepart(match canonical {
                    true => part.body(
                        encoded(attachment.bytes, ContentTransferEncoding::Base64),
                        content_type,
                    ),
                    false => part.body(attachment.bytes, content_type),
                })
            });
        builder.multipart(parts)
    }
    .map_err(|error| Error::InvalidInput(error.to_string()))?;
    let envelope = message.envelope();
    Ok(BuiltMessage {
        raw: message.formatted(),
        envelope_from: envelope.from().map(ToString::to_string).unwrap_or_default(),
        recipients: envelope.to().iter().map(ToString::to_string).collect(),
    })
}

fn mailbox(address: &Address) -> Result<LettreMailbox> {
    let email = address
        .email
        .parse()
        .map_err(|_| Error::InvalidInput(format!("invalid address: {}", address.email)))?;
    Ok(LettreMailbox::new(address.name.clone(), email))
}

#[cfg(test)]
#[path = "../../../tests/mail_mime/lib.rs"]
mod tests;
