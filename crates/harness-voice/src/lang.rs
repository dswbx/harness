//! Language per sentence (whatlang). Only the languages Parakeet TDT v3 can transcribe.

use crate::decision::LangSegment;
use whatlang::{Detector, Lang};

/// Parakeet TDT v3 languages that whatlang knows (whatlang has no Slovak and no Maltese).
const ALLOW: [Lang; 23] = [
    Lang::Eng,
    Lang::Deu,
    Lang::Fra,
    Lang::Spa,
    Lang::Ita,
    Lang::Por,
    Lang::Nld,
    Lang::Pol,
    Lang::Ces,
    Lang::Hun,
    Lang::Fin,
    Lang::Est,
    Lang::Lav,
    Lang::Lit,
    Lang::Dan,
    Lang::Swe,
    Lang::Ron,
    Lang::Slv,
    Lang::Hrv,
    Lang::Bul,
    Lang::Ell,
    Lang::Rus,
    Lang::Ukr,
];

/// Below this many letters there is no guess at all.
const MIN_LETTERS: usize = 3;
/// A guess is reliable only with at least this many letters ...
pub const RELIABLE_LETTERS: usize = 20;
/// ... and at least this confidence. (whatlang's own `is_reliable()` is too strict: it said no
/// to "Move the login box next to API notes." at 0.9.)
pub const RELIABLE_CONFIDENCE: f64 = 0.5;

/// The language of one text.
pub fn detect(text: &str) -> LangSegment {
    let letters = text.chars().filter(|c| c.is_alphabetic()).count();
    let none = |why: String| LangSegment { text: text.to_string(), code: None, conf: None, reliable: false, why };
    if letters < MIN_LETTERS {
        return none(format!("{letters} letters < {MIN_LETTERS}"));
    }
    let Some(info) = Detector::with_allowlist(ALLOW.to_vec()).detect(text) else {
        return none("no language found".into());
    };
    let conf = (info.confidence() * 100.0).round() / 100.0;
    let reliable = info.confidence() >= RELIABLE_CONFIDENCE && letters >= RELIABLE_LETTERS;
    let why = if letters < RELIABLE_LETTERS {
        format!("short: {letters} letters < {RELIABLE_LETTERS}")
    } else if info.confidence() < RELIABLE_CONFIDENCE {
        format!("low confidence {conf} < {RELIABLE_CONFIDENCE}")
    } else {
        format!("ok: {letters} letters, confidence {conf}")
    };
    LangSegment { text: text.to_string(), code: Some(info.lang().code().to_string()), conf: Some(conf), reliable, why }
}

/// Splits on `.?!` that is followed by whitespace or the end of the text.
pub fn split_sentences(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut it = text.chars().peekable();
    while let Some(c) = it.next() {
        cur.push(c);
        if matches!(c, '.' | '?' | '!') && it.peek().is_none_or(|n| n.is_whitespace()) {
            let s = cur.trim();
            if !s.is_empty() {
                out.push(s.to_string());
            }
            cur.clear();
        }
    }
    let s = cur.trim();
    if !s.is_empty() {
        out.push(s.to_string());
    }
    out
}

/// Language of each sentence.
pub fn segments(text: &str) -> Vec<LangSegment> {
    split_sentences(text).iter().map(|s| detect(s)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sentences() {
        assert_eq!(split_sentences("Move this. Und das? 3.5 apples! end"), vec!["Move this.", "Und das?", "3.5 apples!", "end"]);
        assert!(split_sentences("  ").is_empty());
    }

    #[test]
    fn mixed_languages() {
        let s = segments("Move this box to the right. Und mach die Schrift bitte etwas größer. Then delete the old note.");
        let codes: Vec<_> = s.iter().map(|s| s.code.as_deref()).collect();
        assert_eq!(codes, vec![Some("eng"), Some("deu"), Some("eng")]);
        assert!(s[0].reliable && s[1].reliable, "{s:?}");
        // whatlang is unsure about the last one (0.28): it stays a guess.
        assert!(!s[2].reliable && s[2].why.starts_with("low confidence"), "{s:?}");
    }

    #[test]
    fn short_text_is_a_guess() {
        let s = detect("This one.");
        assert!(!s.reliable);
        assert!(s.why.starts_with("short"), "{}", s.why);
        let s = detect("ok");
        assert_eq!(s.code, None);
    }
}
