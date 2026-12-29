use super::{detect_language, visible_html_text};

const DANISH: &str = "Hej Mette, tak for din mail. Jeg har læst dokumentet, og jeg synes, at det ser rigtig godt ud. Vi skal have et møde i næste uge, hvor vi kan tale om budgettet og tidsplanen. Kan du sende mig en invitation til torsdag eftermiddag? Jeg glæder mig til at høre fra dig.";
const FRENCH: &str = "Nous sommes heureux de vous annoncer que notre nouveau bureau ouvrira ses portes le mois prochain. Tous les employés sont invités à une petite réception où seront servis des boissons et un buffet. N'oubliez pas de nous prévenir si vous ne pouvez pas venir, afin que nous puissions tout organiser.";
const GERMAN: &str = "Wir freuen uns, Ihnen mitteilen zu können, dass unser neues Büro im nächsten Monat eröffnet wird. Alle Mitarbeiter sind zu einem kleinen Empfang eingeladen, bei dem Essen und Getränke serviert werden. Bitte geben Sie uns Bescheid, falls Sie nicht kommen können, damit wir alles planen können.";
const ENGLISH: &str = "We are happy to announce that our new office will open next month. All employees are invited to a small reception where food and drinks will be served. Please let us know if you cannot come, so that we can plan everything properly.";
const CHINESE: &str = "我们很高兴地宣布，我们的新办公室将于下个月开业。所有员工都受邀参加一个小型招待会，届时将提供食物和饮料。如果您不能来，请告诉我们，以便我们安排好一切事宜。";

#[test]
fn detects_danish_french_german_english_and_chinese() {
    assert_eq!(detect_language(None, DANISH).as_deref(), Some("da"));
    assert_eq!(detect_language(None, FRENCH).as_deref(), Some("fr"));
    assert_eq!(detect_language(None, GERMAN).as_deref(), Some("de"));
    assert_eq!(detect_language(None, ENGLISH).as_deref(), Some("en"));
    assert_eq!(detect_language(None, CHINESE).as_deref(), Some("zh"));
}

#[test]
fn prefers_the_html_text_over_a_plain_text_stub() {
    let html = format!("<html><body><p>{DANISH}</p></body></html>");
    assert_eq!(
        detect_language(Some(&html), "View this email in your browser.").as_deref(),
        Some("da")
    );
}

#[test]
fn ignores_quoted_reply_lines() {
    let quoted = ENGLISH
        .split(". ")
        .map(|sentence| format!("> {sentence}."))
        .collect::<Vec<_>>()
        .join("\n");
    let reply = format!("{FRENCH}\n\nLe lundi, Alice a écrit :\n{quoted}\n{quoted}");
    assert_eq!(detect_language(None, &reply).as_deref(), Some("fr"));
    assert_eq!(detect_language(None, &quoted), None);
}

#[test]
fn returns_none_for_short_or_mixed_text() {
    assert_eq!(detect_language(None, "Thanks!"), None);
    let mixed = "the maison is très big and la voiture is rouge but the jardin is petit and le chat is noir";
    assert_eq!(detect_language(None, mixed), None);
}

#[test]
fn ignores_markup_and_style() {
    let style =
        "body { font-family: sans-serif; color: #333 } .header { margin: 0 auto; padding: 10px } "
            .repeat(60);
    let script =
        "var message = 'hello world'; function track(event) { return event.target; } ".repeat(60);
    let html = format!(
        "<html><head><style>{style}</style><script>{script}</script></head><body><div class=\"content\" style=\"color:red\"><p>{FRENCH}</p></div></body></html>"
    );
    assert_eq!(detect_language(Some(&html), "").as_deref(), Some("fr"));
}

#[test]
fn detection_of_a_long_newsletter_stays_under_a_millisecond_per_kilobyte() {
    let paragraph =
        format!("<table><tr><td style=\"padding:0;color:#333\"><p>{GERMAN}</p></td></tr></table>");
    let html = paragraph.repeat(50_000 / paragraph.len() + 1);
    let started = std::time::Instant::now();
    let language = detect_language(Some(&html), "");
    let elapsed = started.elapsed();
    eprintln!("newsletter of {} bytes detected in {elapsed:?}", html.len());
    assert_eq!(language.as_deref(), Some("de"));
    assert!(elapsed < std::time::Duration::from_millis(50));
}

#[test]
fn decodes_accented_entities_in_html() {
    let html = "<p>Nous sommes heureux de vous annoncer que notre nouveau bureau ouvrira ses portes le mois prochain. Tous les employ&eacute;s sont invit&#233;s &agrave; une petite r&#xE9;ception o&ugrave; seront servis des boissons et un buffet. N&apos;oubliez pas de nous pr&eacute;venir si vous ne pouvez pas venir, afin que nous puissions tout organiser.</p>";
    assert_eq!(detect_language(Some(html), "").as_deref(), Some("fr"));
}

#[test]
fn keeps_text_after_a_bare_ampersand() {
    let visible = visible_html_text("<p>AT&T and Tom &amp; Jerry &unknown; x &#233;t&eacute;</p>");
    assert!(visible.contains("AT&T and Tom & Jerry"));
    assert!(visible.contains("été"));
}

const RUSSIAN: &str = "Здравствуйте! Мы обновили условия использования сервиса и хотим рассказать, что именно изменилось для вашей организации в новом году. Пожалуйста, ознакомьтесь с новыми правилами до конца месяца.";
const THAI: &str = "เรามีความยินดีที่จะแจ้งให้ทราบว่าสำนักงานแห่งใหม่ของเราจะเปิดทำการในเดือนหน้า พนักงานทุกคนได้รับเชิญให้เข้าร่วมงานเลี้ยงต้อนรับเล็กๆ";
const HINDI: &str = "हमें यह बताते हुए खुशी हो रही है कि हमारा नया कार्यालय अगले महीने खुलेगा। सभी कर्मचारियों को एक छोटे स्वागत समारोह में आमंत्रित किया गया है।";

fn behind_preheader(filler: &str, count: usize) -> String {
    format!(
        "<html><body><div style=\"display:none\">{}</div><table><tr><td><p>{RUSSIAN}</p></td></tr></table></body></html>",
        filler.repeat(count)
    )
}

#[test]
fn reads_past_an_invisible_preheader() {
    let html = behind_preheader("\u{34f}\u{200c}\u{2007}\u{2800}", 400);
    assert_eq!(detect_language(Some(&html), "").as_deref(), Some("ru"));
}

#[test]
fn reads_past_an_invisible_preheader_written_as_entities() {
    let html = behind_preheader("&zwnj;&#8199;&#847;", 1500);
    assert_eq!(detect_language(Some(&html), "").as_deref(), Some("ru"));
}

#[test]
fn reads_past_blank_characters_in_plain_text() {
    let text = format!("{}\n{RUSSIAN}", "\u{200b}\u{a0}".repeat(1500));
    assert_eq!(detect_language(None, &text).as_deref(), Some("ru"));
}

#[test]
fn reads_past_fillers_that_count_as_letters_or_marks() {
    for filler in ["\u{3164}", "\u{ffa0}", "\u{fe0f}", "\u{2066}\u{2069}"] {
        let html = behind_preheader(filler, 1500);
        assert_eq!(detect_language(Some(&html), "").as_deref(), Some("ru"));
    }
}

#[test]
fn still_detects_thai_and_hindi() {
    assert_eq!(detect_language(None, THAI).as_deref(), Some("th"));
    assert_eq!(detect_language(None, HINDI).as_deref(), Some("hi"));
}
