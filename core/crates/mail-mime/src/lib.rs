use std::collections::{HashMap, HashSet};
use std::sync::LazyLock;

use base64::Engine;
use lettre::address::Envelope;
use lettre::message::header::ContentType;
use lettre::message::{
    Attachment as LettreAttachment, Mailbox as LettreMailbox, MessageBuilder, MultiPart, SinglePart,
};
use mail_model::{
    Address, Attachment, Error, ParsedHeaders, RenderedBody, Result, SavedMessage, SendingSignals,
    Unsubscribe,
};
use mail_parser::{AddressList, HeaderForm, Message, MessagePart};

mod charsets;
mod code_pages;
mod images;
mod language;
mod tnef;

pub use images::readable_png;
pub use language::detect_language;

const PREVIEW_LENGTH: usize = 180;
const INLINE_IMAGE_LIMIT: usize = 2 * 1024 * 1024;
const CONTENT_ID_SCHEME: &str = "cid:";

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
        preview: message
            .body_preview(usize::MAX)
            .and_then(|preview| server_preview(preview.trim_end_matches('\u{fffd}'))),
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
    let mut preview = String::new();
    for word in text.split_whitespace().filter_map(language::visible_word) {
        if !preview.is_empty() {
            preview.push(' ');
        }
        preview.push_str(word);
        if preview.chars().count() >= PREVIEW_LENGTH {
            break;
        }
    }
    let preview: String = preview.chars().take(PREVIEW_LENGTH).collect();
    (!preview.is_empty()).then_some(preview)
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
    let attachments = message
        .attachments()
        .enumerate()
        .filter(|(_, part)| {
            !part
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
    html: String,
    inline_content_ids: &mut HashSet<String>,
) -> String {
    let images: Vec<(String, MessagePart)> = message
        .attachments()
        .filter(|part| part.decoded_len() <= INLINE_IMAGE_LIMIT)
        .filter(|part| {
            part.content_type()
                .is_some_and(|content_type| content_type.ctype().eq_ignore_ascii_case("image"))
        })
        .filter_map(|part| Some((part.content_id()?.to_owned(), part)))
        .collect();
    let mut data_urls: HashMap<&String, String> = HashMap::new();
    let mut embedded = String::with_capacity(html.len());
    let mut rest = html.as_str();
    while let Some(position) = rest.find(CONTENT_ID_SCHEME) {
        let (before, reference) = rest.split_at(position);
        let target = &reference[CONTENT_ID_SCHEME.len()..];
        embedded.push_str(before);
        let named = images
            .iter()
            .rev()
            .filter(|(content_id, _)| names_content_id(target, content_id))
            .max_by_key(|(content_id, _)| content_id.len());
        match named {
            Some((content_id, part)) => {
                embedded.push_str(
                    data_urls
                        .entry(content_id)
                        .or_insert_with(|| image_data_url(part)),
                );
                rest = &target[content_id.len()..];
            }
            None => {
                embedded.push_str(CONTENT_ID_SCHEME);
                rest = target;
            }
        }
    }
    embedded.push_str(rest);
    inline_content_ids.extend(data_urls.into_keys().cloned());
    embedded
}

fn names_content_id(target: &str, content_id: &str) -> bool {
    target
        .strip_prefix(content_id)
        .is_some_and(|following| !following.starts_with(|next: char| next.is_ascii_alphanumeric()))
}

fn image_data_url(part: &MessagePart) -> String {
    let decoded = part.decoded();
    let (mime_type, bytes) = match readable_png(&decoded) {
        Some(png) => ("image/png".to_owned(), png),
        None => (
            format!(
                "image/{}",
                part.content_type()
                    .and_then(|content_type| content_type.subtype())
                    .unwrap_or("png")
            ),
            decoded.into_owned(),
        ),
    };
    let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
    format!("data:{mime_type};base64,{encoded}")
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
    message_id: &str,
) -> Result<Option<MultiPart>> {
    if html.is_none() && calendar.is_none() {
        return Ok(None);
    }
    let mut alternative = MultiPart::alternative().singlepart(SinglePart::plain(text.to_owned()));
    if let Some(html) = html {
        let (html, images) = inline_data_images(html, message_id);
        alternative = if images.is_empty() {
            alternative.singlepart(SinglePart::html(html))
        } else {
            alternative.multipart(images.into_iter().fold(
                MultiPart::related().singlepart(SinglePart::html(html)),
                MultiPart::singlepart,
            ))
        };
    }
    let Some(calendar) = calendar else {
        return Ok(Some(alternative));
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
    Ok(Some(
        alternative.singlepart(
            SinglePart::builder()
                .header(content_type)
                .body(calendar.to_owned()),
        ),
    ))
}

fn inline_data_images(html: &str, message_id: &str) -> (String, Vec<SinglePart>) {
    let mut output = String::with_capacity(html.len());
    let mut images = Vec::new();
    let mut content_ids: HashMap<Vec<u8>, String> = HashMap::new();
    let mut rest = html;
    while let Some(index) = rest.find("src=") {
        let value_start = index + "src=".len();
        output.push_str(&rest[..value_start]);
        rest = &rest[value_start..];
        let Some(quote) = rest
            .chars()
            .next()
            .filter(|quote| matches!(quote, '"' | '\''))
        else {
            continue;
        };
        let Some(length) = rest[1..].find(quote) else {
            continue;
        };
        let uri = &rest[1..1 + length];
        let content_id = decode_data_image(uri).map(|(content_type, bytes)| {
            if let Some(content_id) = content_ids.get(&bytes) {
                return content_id.clone();
            }
            let content_id = format!("image{}.{message_id}", images.len() + 1);
            content_ids.insert(bytes.clone(), content_id.clone());
            images.push(LettreAttachment::new_inline(content_id.clone()).body(bytes, content_type));
            content_id
        });
        if let Some(content_id) = content_id {
            output.push(quote);
            output.push_str("cid:");
            output.push_str(&content_id);
            rest = &rest[1 + length..];
        }
    }
    output.push_str(rest);
    (output, images)
}

fn decode_data_image(uri: &str) -> Option<(ContentType, Vec<u8>)> {
    let (header, payload) = uri.split_once(',')?;
    let header = header.to_ascii_lowercase();
    let subtype = header
        .strip_prefix("data:image/")?
        .strip_suffix(";base64")?;
    let subtype = match subtype {
        "png" | "jpeg" | "gif" | "webp" => subtype,
        "jpg" => "jpeg",
        _ => return None,
    };
    let compact: Vec<u8> = payload
        .bytes()
        .filter(|byte| !byte.is_ascii_whitespace())
        .collect();
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(compact)
        .ok()
        .filter(|bytes| bytes.len() <= INLINE_IMAGE_LIMIT)?;
    let content_type = ContentType::parse(&format!("image/{subtype}")).ok()?;
    Some((content_type, bytes))
}

pub fn build_message(outgoing: OutgoingMessage) -> Result<BuiltMessage> {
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
    let alternative = alternative_body(
        &text,
        outgoing.body_html,
        outgoing.calendar,
        outgoing.message_id,
    )?;
    let message = if outgoing.attachments.is_empty() {
        match alternative {
            Some(alternative) => builder.multipart(alternative),
            None => builder.header(ContentType::TEXT_PLAIN).body(text),
        }
    } else {
        let body = match alternative {
            Some(alternative) => MultiPart::mixed().multipart(alternative),
            None => MultiPart::mixed().singlepart(SinglePart::plain(text)),
        };
        let parts = outgoing
            .attachments
            .into_iter()
            .fold(body, |parts, attachment| {
                let content_type = ContentType::parse(&attachment.mime_type)
                    .unwrap_or_else(|_| ContentType::parse("application/octet-stream").unwrap());
                parts.singlepart(
                    LettreAttachment::new(attachment.filename).body(attachment.bytes, content_type),
                )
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
