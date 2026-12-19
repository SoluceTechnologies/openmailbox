use whatlang::Lang;

const MINIMUM_LETTERS: usize = 40;
const SAMPLE_LENGTH: usize = 4000;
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
        sample.push_str(line);
        sample.push('\n');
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
        sample.push(' ');
    }
    sample
}

fn push_text(sample: &mut String, text: &str, hidden: bool) {
    if hidden {
        return;
    }
    let mut in_entity = false;
    for character in text.chars() {
        match character {
            '&' => in_entity = true,
            ';' if in_entity => {
                in_entity = false;
                sample.push(' ');
            }
            _ if in_entity && !(character.is_ascii_alphanumeric() || character == '#') => {
                in_entity = false;
                sample.push(character);
            }
            _ if in_entity => {}
            _ => sample.push(character),
        }
    }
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
