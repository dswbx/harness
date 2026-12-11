//! Language detection (whatlang) per text and per sentence.

use serde::Serialize;
use whatlang::{Detector, Lang};

/// Parakeet TDT v3 languages that whatlang knows (no Slovak/Maltese in whatlang).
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

#[derive(Serialize, Clone, Debug)]
pub struct LangInfo {
    pub code: &'static str,
    pub name: &'static str,
    pub confidence: f64,
    /// False for short text or a low-confidence guess. Show it as a guess, not a fact.
    pub reliable: bool,
}

#[derive(Serialize, Clone, Debug)]
pub struct Segment {
    pub text: String,
    pub lang: Option<LangInfo>,
}

pub fn detect(text: &str) -> Option<LangInfo> {
    if text.chars().filter(|c| c.is_alphabetic()).count() < 3 {
        return None;
    }
    let info = Detector::with_allowlist(ALLOW.to_vec()).detect(text)?;
    Some(LangInfo {
        code: info.lang().code(),
        name: info.lang().eng_name(),
        confidence: (info.confidence() * 100.0).round() / 100.0,
        // whatlang guesses on short text; under ~20 letters the result is mostly noise.
        // (`is_reliable()` is too strict: it said no to "Move the login box next to API notes." at 0.9.)
        reliable: info.confidence() >= 0.5 && text.chars().filter(|c| c.is_alphabetic()).count() >= 20,
    })
}

/// Split on `.?!` followed by whitespace or end of text.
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

pub fn segments(text: &str) -> Vec<Segment> {
    split_sentences(text).into_iter().map(|t| Segment { lang: detect(&t), text: t }).collect()
}
