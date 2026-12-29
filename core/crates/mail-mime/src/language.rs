use whatlang::Lang;

const MINIMUM_LETTERS: usize = 40;
const SAMPLE_LENGTH: usize = 4000;
const ENTITY_LENGTH_LIMIT: usize = 10;
const HIDDEN_CONTENT_TAGS: [&str; 3] = ["style", "script", "head"];

pub fn detect_language(html: Option<&str>, text: &str) -> Option<String> {
    let visible = match html {
        Some(html) if !html.trim().is_empty() => visible_html_text(html),
        _ => visible_plain_text(text),
    };
    if visible
        .chars()
        .filter(|letter| letter.is_alphabetic())
        .count()
        < MINIMUM_LETTERS
    {
        return None;
    }
    let info = whatlang::detect(&visible)?;
    if !info.is_reliable() {
        return None;
    }
    iso_639_1(info.lang()).map(str::to_string)
}

fn visible_plain_text(text: &str) -> String {
    let mut sample = String::new();
    for line in text
        .lines()
        .filter(|line| !line.trim_start().starts_with('>'))
    {
        push_visible(&mut sample, line);
        push_visible(&mut sample, " ");
        if sample.len() >= SAMPLE_LENGTH {
            break;
        }
    }
    sample
}

fn visible_html_text(html: &str) -> String {
    let mut sample = String::new();
    let mut rest = html;
    let mut hidden_until: Option<&str> = None;
    while sample.len() < SAMPLE_LENGTH {
        let Some(tag_start) = rest.find('<') else {
            push_text(&mut sample, rest, hidden_until.is_some());
            break;
        };
        push_text(&mut sample, &rest[..tag_start], hidden_until.is_some());
        rest = &rest[tag_start + 1..];
        let tag_end = rest.find('>').unwrap_or(rest.len());
        let tag = &rest[..tag_end];
        rest = rest.get(tag_end + 1..).unwrap_or("");
        let name = tag
            .trim_start_matches('/')
            .split(|character: char| character.is_whitespace() || character == '/')
            .next()
            .unwrap_or("")
            .to_ascii_lowercase();
        match hidden_until {
            Some(hidden_name) if tag.starts_with('/') && name == hidden_name => hidden_until = None,
            None if !tag.starts_with('/') => {
                hidden_until = HIDDEN_CONTENT_TAGS
                    .into_iter()
                    .find(|hidden| *hidden == name);
            }
            _ => {}
        }
        push_visible(&mut sample, " ");
    }
    sample
}

fn is_invisible(character: char) -> bool {
    matches!(
        character,
        '\u{ad}'
            | '\u{34f}'
            | '\u{180e}'
            | '\u{200b}'..='\u{200f}'
            | '\u{2060}'..='\u{2064}'
            | '\u{2066}'..='\u{2069}'
            | '\u{2800}'
            | '\u{3164}'
            | '\u{fe00}'..='\u{fe0f}'
            | '\u{feff}'
            | '\u{ffa0}'
    )
}

pub(crate) fn visible_word(word: &str) -> Option<&str> {
    let shapes_text = |character| matches!(character, '\u{fe00}'..='\u{fe0f}');
    word.chars()
        .any(|character| !is_invisible(character))
        .then(|| word.trim_matches(|character| is_invisible(character) && !shapes_text(character)))
}

fn push_visible(sample: &mut String, text: &str) {
    for character in text.chars().filter(|character| !is_invisible(*character)) {
        if !character.is_whitespace() {
            sample.push(character);
        } else if !sample.is_empty() && !sample.ends_with(' ') {
            sample.push(' ');
        }
    }
}

fn push_text(sample: &mut String, text: &str, hidden: bool) {
    if hidden {
        return;
    }
    let mut rest = text;
    while let Some(ampersand) = rest.find('&') {
        push_visible(sample, &rest[..ampersand]);
        rest = &rest[ampersand..];
        match rest[1..]
            .bytes()
            .take(ENTITY_LENGTH_LIMIT + 1)
            .position(|byte| byte == b';')
        {
            Some(length) if length > 0 => {
                let decoded = decode_entity(&rest[1..1 + length]).unwrap_or(' ');
                push_visible(sample, decoded.encode_utf8(&mut [0; 4]));
                rest = &rest[length + 2..];
            }
            _ => {
                sample.push('&');
                rest = &rest[1..];
            }
        }
    }
    push_visible(sample, rest);
}

fn decode_entity(name: &str) -> Option<char> {
    if let Some(number) = name.strip_prefix('#') {
        let code = match number.strip_prefix(['x', 'X']) {
            Some(hex) => u32::from_str_radix(hex, 16).ok()?,
            None => number.parse().ok()?,
        };
        return char::from_u32(code);
    }
    Some(match name {
        "nbsp" => ' ',
        "amp" => '&',
        "lt" => '<',
        "gt" => '>',
        "quot" => '"',
        "apos" => '\'',
        "eacute" => 'é',
        "egrave" => 'è',
        "ecirc" => 'ê',
        "euml" => 'ë',
        "agrave" => 'à',
        "acirc" => 'â',
        "auml" => 'ä',
        "aring" => 'å',
        "atilde" => 'ã',
        "aelig" => 'æ',
        "ccedil" => 'ç',
        "igrave" => 'ì',
        "iacute" => 'í',
        "icirc" => 'î',
        "iuml" => 'ï',
        "ntilde" => 'ñ',
        "ograve" => 'ò',
        "oacute" => 'ó',
        "ocirc" => 'ô',
        "ouml" => 'ö',
        "otilde" => 'õ',
        "oslash" => 'ø',
        "ugrave" => 'ù',
        "uacute" => 'ú',
        "ucirc" => 'û',
        "uuml" => 'ü',
        "szlig" => 'ß',
        "Eacute" => 'É',
        "Egrave" => 'È',
        "Ecirc" => 'Ê',
        "Euml" => 'Ë',
        "Agrave" => 'À',
        "Acirc" => 'Â',
        "Auml" => 'Ä',
        "Aring" => 'Å',
        "Atilde" => 'Ã',
        "AElig" => 'Æ',
        "Ccedil" => 'Ç',
        "Iacute" => 'Í',
        "Icirc" => 'Î',
        "Iuml" => 'Ï',
        "Ntilde" => 'Ñ',
        "Oacute" => 'Ó',
        "Ocirc" => 'Ô',
        "Ouml" => 'Ö',
        "Oslash" => 'Ø',
        "Uacute" => 'Ú',
        "Ucirc" => 'Û',
        "Uuml" => 'Ü',
        _ => return None,
    })
}

fn iso_639_1(language: Lang) -> Option<&'static str> {
    Some(match language {
        Lang::Ara => "ar",
        Lang::Cmn => "zh",
        Lang::Dan => "da",
        Lang::Deu => "de",
        Lang::Eng => "en",
        Lang::Fra => "fr",
        Lang::Hin => "hi",
        Lang::Ind => "id",
        Lang::Ita => "it",
        Lang::Jpn => "ja",
        Lang::Kor => "ko",
        Lang::Nld => "nl",
        Lang::Pol => "pl",
        Lang::Por => "pt",
        Lang::Rus => "ru",
        Lang::Spa => "es",
        Lang::Tha => "th",
        Lang::Tur => "tr",
        Lang::Ukr => "uk",
        Lang::Vie => "vi",
        _ => return None,
    })
}

#[cfg(test)]
#[path = "../../../tests/mail_mime/language.rs"]
mod tests;
