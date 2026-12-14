//! Words and UI actions merged into one timeline, and the Markdown the Agent gets.
//!
//! Example output:
//!
//! ```text
//! [00:01.2] "make this"
//! [00:01.8] → selected rect "Login" (#r1)
//! [00:02.0] "bigger"
//! ```

use crate::decision::{Decision, WordRef};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

/// What a UI action was done to.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Target {
    pub id: String,
    pub label: String,
    #[serde(rename = "type")]
    pub kind: String,
}

/// One UI action, one line of `actions.jsonl`. Times are audio ms (the Frontend maps its clock
/// to audio time).
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct VoiceAction {
    pub t_ms: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end_ms: Option<f64>,
    pub kind: String,
    #[serde(default)]
    pub target: Target,
    #[serde(default, skip_serializing_if = "serde_json::Value::is_null")]
    pub detail: serde_json::Value,
    /// How the Frontend describes the action ("moved the Login box right"). The core cannot
    /// describe canvas or chat actions itself; without it, [`describe_action`] makes a generic one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    /// `performance.now()` at the action, for checking the clock mapping later.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub perf_ms: Option<f64>,
}

/// A final word with its utterance.
#[derive(Debug, Clone, PartialEq)]
pub struct TimelineWord {
    pub utt: u32,
    pub w: String,
    pub start_ms: u64,
    pub end_ms: u64,
}

/// A label on screen, for label fixes.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct LabelRef {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    pub label: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct LabelFix {
    pub from: String,
    pub to: String,
    pub id: Option<String>,
    /// Normalized edit distance (0 = same).
    pub score: f64,
    pub start_ms: u64,
}

#[derive(Debug, Clone, PartialEq)]
pub enum TimelineItem<'a> {
    Word(&'a TimelineWord),
    /// An action with its index in the actions given to [`merge`].
    Action(usize, &'a VoiceAction),
}

/// One line of the timeline, for a UI: the words spoken between two actions, or one action.
/// The same lines as the Markdown, without the label fixes.
#[derive(Debug, Clone, PartialEq)]
pub struct Line {
    pub t_ms: u64,
    /// The words without fillers, or the action as [`describe_action`] says it (with element
    /// ids, for the Agent).
    pub text: String,
    /// The same for people: actions without element ids ([`describe_action_for_people`]).
    pub shown: String,
    /// The action's index in the actions given to [`build`] (`actions.jsonl`); `None` for words.
    pub action: Option<usize>,
    /// The action's kind (`el.select`); `None` for words.
    pub action_kind: Option<String>,
}

/// The result of [`build`].
#[derive(Debug, Clone, PartialEq)]
pub struct Timeline {
    pub markdown: String,
    /// The lines of `markdown`, in order.
    pub lines: Vec<Line>,
    /// Word fix, merge, label fix and filler decisions, in that order.
    pub decisions: Vec<Decision>,
}

/// A piece of what was heard: the final of one utterance, or a `pass` over several.
#[derive(Debug, Clone, PartialEq)]
pub struct Heard {
    pub start_ms: u64,
    pub text: String,
    pub words: Vec<TimelineWord>,
}

/// What the recording heard, in order: each `pass` in place of the finals of its utterances, the
/// other finals as they are, with the `word_fix` decisions applied. A pass word belongs to the last of its utterances that starts at or
/// before it.
pub fn heard(decisions: &[Decision]) -> Vec<Heard> {
    let passed: HashSet<u32> =
        decisions.iter().filter_map(|d| if let Decision::Pass { utts, .. } = d { Some(utts.iter().copied()) } else { None }).flatten().collect();
    let starts: Vec<(u32, u64)> =
        decisions.iter().filter_map(|d| if let Decision::Final { utt, start, .. } = d { Some((*utt, *start)) } else { None }).collect();
    let mut out: Vec<Heard> = decisions
        .iter()
        .filter_map(|d| match d {
            Decision::Final { utt, start, text, words, .. } if !passed.contains(utt) => Some(Heard {
                start_ms: *start,
                text: text.clone(),
                words: words.iter().map(|w| TimelineWord { utt: *utt, w: w.w.clone(), start_ms: w.s, end_ms: w.e }).collect(),
            }),
            Decision::Pass { utts, from, text, words, .. } => {
                let utt_of =
                    |s: u64| starts.iter().filter(|(u, st)| utts.contains(u) && *st <= s).map(|(u, _)| *u).next_back().or(utts.first().copied()).unwrap_or(0);
                Some(Heard {
                    start_ms: *from,
                    text: text.clone(),
                    words: words.iter().map(|w| TimelineWord { utt: utt_of(w.s), w: w.w.clone(), start_ms: w.s, end_ms: w.e }).collect(),
                })
            }
            _ => None,
        })
        .collect();
    out.sort_by_key(|h| h.start_ms);
    let fixes: Vec<(&str, &str)> =
        decisions.iter().filter_map(|d| if let Decision::WordFix { from, to, .. } = d { Some((from.as_str(), to.as_str())) } else { None }).collect();
    for h in &mut out {
        for (from, to) in &fixes {
            h.words = fix_words(std::mem::take(&mut h.words), from, to);
            let tokens: Vec<TimelineWord> = h.text.split_whitespace().map(|w| TimelineWord { utt: 0, w: w.into(), start_ms: 0, end_ms: 0 }).collect();
            h.text = fix_words(tokens, from, to).into_iter().map(|w| w.w).collect::<Vec<_>>().join(" ");
        }
    }
    out
}

/// Replaces each run of words that reads `from` (punctuation at the ends left out) with one word
/// `to`, keeping the punctuation before the first and after the last word. Times: first to last.
fn fix_words(words: Vec<TimelineWord>, from: &str, to: &str) -> Vec<TimelineWord> {
    let n = token_count(from);
    if n == 0 || words.len() < n {
        return words;
    }
    let mut out = Vec::with_capacity(words.len());
    let mut i = 0;
    while i < words.len() {
        let run = &words[i..(i + n).min(words.len())];
        if run.len() == n && run.iter().map(|w| clean(&w.w)).collect::<Vec<_>>().join(" ") == from {
            let (first, last) = (&run[0], &run[n - 1]);
            // `to` with punctuation of its own at an end ("Yahoo!") keeps it in place of the heard one.
            let own = |c: Option<char>| c.is_some_and(|c| !c.is_alphanumeric());
            let lead = if own(to.chars().next()) { "" } else { &first.w[..first.w.len() - first.w.trim_start_matches(|c: char| !c.is_alphanumeric()).len()] };
            let trail = if own(to.chars().next_back()) { "" } else { &last.w[last.w.trim_end_matches(|c: char| !c.is_alphanumeric()).len()..] };
            out.push(TimelineWord { utt: first.utt, w: format!("{lead}{to}{trail}"), start_ms: first.start_ms, end_ms: last.end_ms });
            i += n;
        } else {
            out.push(words[i].clone());
            i += 1;
        }
    }
    out
}

/// The consonants of a normalized word (the first letter stays, vowel or not): the speech model
/// mixes up vowels far more than consonants.
fn consonants(s: &str) -> String {
    s.chars().enumerate().filter(|(i, c)| *i == 0 || !"aeiouy".contains(*c)).map(|(_, c)| c).collect()
}

/// Spelling alone cannot tell "torso" (said "Turso") from "turbo": both are one letter off. Their
/// consonants can: `trs` and `trs`, but `trb`. Short words need the same consonants; from four on,
/// one may differ ("Super base" → "Supabase": `sprbs`, `spbs`).
fn sounds_alike(a: &str, b: &str) -> bool {
    let (ca, cb) = (consonants(a), consonants(b));
    let max = if ca.chars().count().max(cb.chars().count()) >= 4 { 1 } else { 0 };
    levenshtein(&ca, &cb) <= max
}

/// Word fixes are stricter than label fixes: they change the text, not only add a note for the Agent.
pub const WORD_FIX_THRESHOLD: f64 = 0.25;

/// Near matches of the user's word list `dict` in `words`, in order and without overlaps: one to
/// three words (as many as the list word has, at least two) within [`WORD_FIX_THRESHOLD`], or the
/// same word in other case. Example: "Tirso" and "turso" → "Turso".
pub fn word_fixes(words: &[TimelineWord], dict: &[String]) -> Vec<LabelFix> {
    // Each list word with its letters only (`norm`) and without punctuation at its ends (`clean`).
    let dict: Vec<(&str, &str, String)> = dict.iter().map(|d| d.trim()).filter(|d| norm(d).chars().count() >= 4).map(|d| (d, clean(d), norm(d))).collect();
    let mut out = Vec::new();
    let mut i = 0;
    while i < words.len() {
        let mut best: Option<(usize, LabelFix)> = None;
        for (d, dc, nd) in &dict {
            for n in 1..=token_count(d).clamp(2, 3) {
                // Never across utterances: the editor text fixes each one apart (`heard`).
                if i + n > words.len() || words[i + 1..i + n].iter().any(|w| w.utt != words[i].utt) {
                    break;
                }
                let parts: Vec<&str> = words[i..i + n].iter().map(|w| clean(&w.w)).collect();
                if parts.iter().any(|p| p.is_empty())
                    || (n > 1 && (STOP_START.contains(&parts[0].to_lowercase().as_str()) || STOP_END.contains(&parts[n - 1].to_lowercase().as_str())))
                {
                    continue;
                }
                let from = parts.join(" ");
                // Already the list word (its punctuation aside): nothing to fix, so a second run fixes nothing.
                if from == *dc {
                    continue;
                }
                let nf = norm(&from);
                let score = if nf == *nd { 0.0 } else { norm_levenshtein(&nf, nd) };
                // A list word of 4 letters is one vowel from many common words ("Nate", "note"): case only.
                let max = if nd.chars().count() < 5 { 0.0 } else { WORD_FIX_THRESHOLD };
                if nf.chars().count() < 3 || score > max || !sounds_alike(&nf, nd) {
                    continue;
                }
                if best.as_ref().is_none_or(|(_, b)| score < b.score) {
                    best = Some((n, LabelFix { from, to: (*d).to_owned(), id: None, score, start_ms: words[i].start_ms }));
                }
            }
        }
        match best {
            Some((n, fix)) => {
                out.push(fix);
                i += n;
            }
            None => i += 1,
        }
    }
    out
}

/// The words the recording heard ([`heard`]), in order.
pub fn words_from(decisions: &[Decision]) -> Vec<TimelineWord> {
    heard(decisions).into_iter().flat_map(|h| h.words).collect()
}

/// The text the recording heard ([`heard`]), for the editor.
pub fn text_from(decisions: &[Decision]) -> String {
    heard(decisions).iter().map(|h| h.text.trim()).filter(|t| !t.is_empty()).collect::<Vec<_>>().join(" ")
}

/// Builds the Agent's Markdown from the pipeline decisions and the actions.
/// `dict`: the user's word list; its near matches become `word_fix` decisions and the timeline says
/// the list word.
pub fn build(decisions: &[Decision], actions: &[VoiceAction], labels: &[LabelRef], dict: &[String]) -> Timeline {
    let mut words = words_from(decisions);
    let word_fixes = word_fixes(&words, dict);
    for f in &word_fixes {
        words = fix_words(words, &f.from, &f.to);
    }
    let (items, merges) = merge(&words, actions);
    let mut out: Vec<Decision> =
        word_fixes.iter().map(|f| Decision::WordFix { t: f.start_ms, from: f.from.clone(), to: f.to.clone(), dist: round3(f.score) }).collect();
    out.extend(merges);
    let fixes = suggest_label_fixes(&words, labels, LABEL_FIX_THRESHOLD);
    out.extend(fixes.iter().map(|f| Decision::LabelFix { t: f.start_ms, from: f.from.clone(), to: f.to.clone(), id: f.id.clone(), dist: round3(f.score) }));
    let (markdown, lines, fillers) = render(&items, &fixes);
    out.extend(fillers);
    Timeline { markdown, lines, decisions: out }
}

fn round3(x: f64) -> f64 {
    (x * 1000.0).round() / 1000.0
}

/// Merges words and actions by time. An action goes after the last word whose start is at or
/// before the action time. Stable for equal times. Also returns one merge decision per action.
pub fn merge<'a>(words: &'a [TimelineWord], actions: &'a [VoiceAction]) -> (Vec<TimelineItem<'a>>, Vec<Decision>) {
    let mut ws: Vec<&TimelineWord> = words.iter().collect();
    ws.sort_by_key(|w| w.start_ms);
    let mut acts: Vec<(usize, &VoiceAction)> = actions.iter().enumerate().collect();
    acts.sort_by(|a, b| a.1.t_ms.total_cmp(&b.1.t_ms));
    let mut out = Vec::with_capacity(ws.len() + acts.len());
    let mut decisions = Vec::with_capacity(acts.len());
    let mut wi = 0;
    for (index, a) in acts {
        while wi < ws.len() && (ws[wi].start_ms as f64) <= a.t_ms {
            out.push(TimelineItem::Word(ws[wi]));
            wi += 1;
        }
        let (after, rule) = match wi.checked_sub(1).map(|i| ws[i]) {
            Some(w) => (Some(WordRef { w: w.w.clone(), s: w.start_ms }), "after the last word that starts at or before the action"),
            None if ws.is_empty() => (None, "no words"),
            None => (None, "before the first word"),
        };
        decisions.push(Decision::Merge { t: a.t_ms.max(0.0).round() as u64, action: index, kind: a.kind.clone(), after, rule: rule.into() });
        out.push(TimelineItem::Action(index, a));
    }
    out.extend(ws[wi..].iter().map(|w| TimelineItem::Word(w)));
    (out, decisions)
}

/// `mm:ss.t` (tenths, rounded down).
pub fn fmt_time(ms: f64) -> String {
    let tenths = (ms / 100.0).floor().max(0.0) as u64;
    let s = tenths / 10;
    format!("{:02}:{:02}.{}", s / 60, s % 60, tenths % 10)
}

fn str_of(v: &serde_json::Value) -> String {
    match v {
        serde_json::Value::String(s) => s.clone(),
        serde_json::Value::Null => String::new(),
        other => other.to_string(),
    }
}

fn num_of(v: &serde_json::Value) -> f64 {
    match v {
        serde_json::Value::Number(n) => n.as_f64().unwrap_or(f64::NAN),
        serde_json::Value::String(s) => s.parse().unwrap_or(f64::NAN),
        _ => f64::NAN,
    }
}

fn signed(n: f64) -> String {
    if n == 0.0 {
        "+0".into()
    } else if n > 0.0 {
        format!("+{n}")
    } else {
        format!("{n}")
    }
}

/// The action's own text, or a description from its kind and target. The spike's kinds get a
/// specific text; others a generic one (`<kind> <type> "<label>" (#id)`). For the Agent: it keeps
/// element ids so it can find the element.
pub fn describe_action(a: &VoiceAction) -> String {
    describe(a, true)
}

/// [`describe_action`] for people: no element ids (`moved rect "Login" (+40, -12)`).
pub fn describe_action_for_people(a: &VoiceAction) -> String {
    describe(a, false)
}

fn describe(a: &VoiceAction, ids: bool) -> String {
    if let Some(text) = a.text.as_deref().filter(|t| !t.trim().is_empty()) {
        return text.to_string();
    }
    let t = &a.target;
    let q = |s: &str| format!("\"{s}\"");
    let r#ref = if t.id.is_empty() || !ids { String::new() } else { format!(" (#{})", t.id) };
    // What an element is called where the Agent text names it by id alone.
    let el = if ids {
        format!("#{}", t.id)
    } else if t.label.is_empty() {
        t.kind.clone()
    } else {
        format!("{} {}", t.kind, q(&t.label))
    };
    let d = |k: &str| a.detail.get(k).map(str_of).unwrap_or_default();
    let n = |k: &str| a.detail.get(k).map_or(f64::NAN, num_of);
    match a.kind.as_str() {
        "panel.open" => format!("opened panel {}", q(&t.label)),
        "panel.switch" => format!("switched panel {} → {}", q(&d("from")), q(&d("to"))),
        "row.select" => format!("selected row {}{}", q(&t.label), r#ref),
        "text.select" => format!("selected text {} in {}", q(&d("text")), q(&t.label)),
        "message.select" if !d("text").is_empty() => format!("selected text {} in message {}", q(&d("text")), q(&t.label)),
        "message.select" => format!("selected message {}", q(&t.label)),
        "el.select" => format!("selected {} {}{}", t.kind, q(&t.label), r#ref),
        "el.deselect" => format!("deselected {} {}{}", t.kind, q(&t.label), r#ref),
        "el.move" => format!("moved {el} ({}, {})", signed(n("toX") - n("fromX")), signed(n("toY") - n("fromY"))),
        "el.edit" if ids => format!("edited {el} label {} -> {}", q(&d("before")), q(&d("after"))),
        "el.edit" => format!("edited {} label {} -> {}", t.kind, q(&d("before")), q(&d("after"))),
        "el.color" => format!("colored {el} {} -> {}", d("from"), d("to")),
        "el.delete" => format!("deleted {} {}{}", t.kind, q(&t.label), r#ref),
        "el.hover" => format!("hover {} {}{}", t.kind, q(&t.label), r#ref),
        kind => {
            let mut s = kind.to_string();
            if !t.kind.is_empty() {
                s = format!("{s} {}", t.kind);
            }
            if !t.label.is_empty() {
                s = format!("{s} {}", q(&t.label));
            }
            s + &r#ref
        }
    }
}

/// Hesitation sounds Parakeet writes out. Left out of the Agent's text only.
const FILLERS: &[&str] = &["uh", "um", "uhm", "erm", "hmm", "mhm", "äh", "ähm", "öh", "euh"];

pub fn is_filler(w: &str) -> bool {
    let letters: String = w.chars().filter(|c| c.is_alphabetic()).flat_map(char::to_lowercase).collect();
    FILLERS.contains(&letters.as_str())
}

fn is_punct(c: char) -> bool {
    matches!(c, '.' | ',' | '?' | '!')
}

/// Joins words without fillers. A filler's trailing punctuation moves to the word before it.
/// Also returns the fillers that were left out.
pub fn join_words<'a>(words: &[&'a TimelineWord]) -> (String, Vec<&'a TimelineWord>) {
    let mut out: Vec<String> = Vec::new();
    let mut fillers = Vec::new();
    for w in words {
        if !is_filler(&w.w) {
            out.push(w.w.clone());
            continue;
        }
        fillers.push(*w);
        let body = w.w.trim_end_matches(is_punct);
        let tail = &w.w[body.len()..];
        if let Some(last) = out.last_mut()
            && !tail.is_empty()
            && !last.ends_with(is_punct)
        {
            last.push_str(tail);
        }
    }
    (out.join(" "), fillers)
}

/// Groups words between actions into one quoted line; each action is its own line. Returns the
/// Markdown, its lines and one filler decision per word left out.
fn render(items: &[TimelineItem], fixes: &[LabelFix]) -> (String, Vec<Line>, Vec<Decision>) {
    let mut out: Vec<Line> = Vec::new();
    let mut decisions = Vec::new();
    let mut group: Vec<&TimelineWord> = Vec::new();
    let mut flush = |group: &mut Vec<&TimelineWord>, out: &mut Vec<Line>| {
        let (text, fillers) = join_words(group);
        decisions.extend(fillers.iter().map(|w| Decision::Filler { t: w.start_ms, utt: w.utt, word: w.w.clone() }));
        if let (false, Some(first)) = (text.is_empty(), group.first()) {
            out.push(Line { t_ms: first.start_ms, shown: text.clone(), text, action: None, action_kind: None });
        }
        group.clear();
    };
    for it in items {
        match it {
            TimelineItem::Word(w) => group.push(w),
            TimelineItem::Action(i, a) => {
                flush(&mut group, &mut out);
                out.push(Line {
                    t_ms: a.t_ms.max(0.0) as u64,
                    text: describe_action(a),
                    shown: describe_action_for_people(a),
                    action: Some(*i),
                    action_kind: Some(a.kind.clone()),
                });
            }
        }
    }
    flush(&mut group, &mut out);
    let mut lines: Vec<String> = out
        .iter()
        .map(|l| match l.action {
            None => format!("[{}] \"{}\"", fmt_time(l.t_ms as f64), l.text),
            Some(_) => format!("[{}] → {}", fmt_time(l.t_ms as f64), l.text),
        })
        .collect();
    if !fixes.is_empty() {
        lines.push(String::new());
        lines.push("Label fixes:".into());
        for f in fixes {
            let id = f.id.as_deref().map(|id| format!(" (#{id})")).unwrap_or_default();
            lines.push(format!("- \"{}\" → \"{}\"{id}", f.from, f.to));
        }
    }
    (lines.join("\n"), out, decisions)
}

/// Label fixes with a normalized edit distance above this are dropped.
pub const LABEL_FIX_THRESHOLD: f64 = 0.34;

/// A phrase must not start with one of these, so "the Changes" never becomes "Changes".
const STOP_START: &[&str] =
    &["a", "an", "the", "this", "that", "these", "those", "to", "of", "in", "on", "at", "for", "and", "or", "but", "with", "next", "it", "is", "my", "your"];
/// Nor end with one of these. Shorter list: "log in" and "sign up" must still match.
const STOP_END: &[&str] = &["a", "an", "the", "to", "of", "and", "or", "this", "that", "my", "your"];

/// Lowercase letters and digits only.
fn norm(s: &str) -> String {
    s.chars().filter(|c| c.is_alphanumeric()).flat_map(char::to_lowercase).collect()
}

/// Trims non-letters and non-digits from both ends.
fn clean(w: &str) -> &str {
    w.trim_matches(|c: char| !c.is_alphanumeric())
}

fn token_count(label: &str) -> usize {
    label.split_whitespace().count()
}

/// Word indexes already covered by an exact (case- and space-insensitive) label match.
fn exact_spans(words: &[&TimelineWord], labels: &[LabelRef]) -> HashSet<usize> {
    let mut covered = HashSet::new();
    for lab in labels {
        let nl = norm(&lab.label);
        let target = lab.label.trim().to_lowercase();
        let n = token_count(&lab.label);
        if n == 0 {
            continue;
        }
        for i in 0..words.len().saturating_sub(n - 1) {
            let slice: Vec<&str> = words[i..i + n].iter().map(|w| clean(&w.w)).collect();
            if slice.join(" ").to_lowercase() == target || (n > 1 && norm(&slice.concat()) == nl) {
                covered.extend(i..i + n);
            }
        }
    }
    covered
}

pub fn levenshtein(a: &str, b: &str) -> usize {
    if a == b {
        return 0;
    }
    let a: Vec<char> = a.chars().collect();
    let b: Vec<char> = b.chars().collect();
    let mut prev: Vec<usize> = (0..=b.len()).collect();
    for i in 1..=a.len() {
        let mut cur = vec![i; b.len() + 1];
        for j in 1..=b.len() {
            cur[j] = (prev[j] + 1).min(cur[j - 1] + 1).min(prev[j - 1] + usize::from(a[i - 1] != b[j - 1]));
        }
        prev = cur;
    }
    prev[b.len()]
}

pub fn norm_levenshtein(a: &str, b: &str) -> f64 {
    let m = a.chars().count().max(b.chars().count());
    if m == 0 { 0.0 } else { levenshtein(a, b) as f64 / m as f64 }
}

/// Fuzzy-matches words and 2-word phrases (plus phrases as long as a label, up to 3 words)
/// against on-screen labels. Skips exact matches. Keeps the best match per phrase.
pub fn suggest_label_fixes(words: &[TimelineWord], labels: &[LabelRef], threshold: f64) -> Vec<LabelFix> {
    let mut ws: Vec<&TimelineWord> = words.iter().collect();
    ws.sort_by_key(|w| w.start_ms);
    // Best fix per (start word, length), in insertion order.
    let mut best: Vec<((usize, usize), LabelFix)> = Vec::new();
    let covered = exact_spans(&ws, labels);
    for i in 0..ws.len() {
        for lab in labels {
            let mut sizes = vec![1, 2];
            let lt = token_count(&lab.label);
            if !sizes.contains(&lt) {
                sizes.push(lt);
            }
            for n in sizes {
                if n == 0 || n > 3 || i + n > ws.len() {
                    continue;
                }
                // Skip phrases that touch words already matching a label exactly.
                if (i..i + n).any(|k| covered.contains(&k)) {
                    continue;
                }
                let parts: Vec<&str> = ws[i..i + n].iter().map(|w| clean(&w.w)).collect();
                if n > 1 && (STOP_START.contains(&parts[0].to_lowercase().as_str()) || STOP_END.contains(&parts[n - 1].to_lowercase().as_str())) {
                    continue;
                }
                let from = parts.join(" ");
                let (nf, nl) = (norm(&from), norm(&lab.label));
                if nf.chars().count() < 3 || nl.chars().count() < 3 || from.to_lowercase() == lab.label.to_lowercase() {
                    continue;
                }
                let score = norm_levenshtein(&nf, &nl);
                if score > threshold {
                    continue;
                }
                let fix = LabelFix { from, to: lab.label.clone(), id: lab.id.clone(), score, start_ms: ws[i].start_ms };
                match best.iter_mut().find(|(k, _)| *k == (i, n)) {
                    Some((_, cur)) if score < cur.score => *cur = fix,
                    Some(_) => {}
                    None => best.push(((i, n), fix)),
                }
            }
        }
    }
    // Drop overlapping lower-quality matches: best score first, then one per (from, label).
    let mut sorted: Vec<LabelFix> = best.into_iter().map(|(_, f)| f).collect();
    sorted.sort_by(|a, b| a.score.total_cmp(&b.score).then(a.start_ms.cmp(&b.start_ms)));
    let mut seen = HashSet::new();
    let mut out: Vec<LabelFix> =
        sorted.into_iter().filter(|f| seen.insert(format!("{}=>{}", f.from.to_lowercase(), f.id.as_deref().unwrap_or(&f.to)))).collect();
    out.sort_by_key(|f| f.start_ms);
    out
}

#[cfg(test)]
mod tests {
    //! Ported from `spikes/voice-parakeet/web/src/timeline/timeline.test.ts`.
    use super::*;
    use crate::decision::FinalWord;

    fn w(t: &str, start: u64) -> TimelineWord {
        TimelineWord { utt: 1, w: t.into(), start_ms: start, end_ms: start + 200 }
    }

    fn act(t_ms: f64, id: &str) -> VoiceAction {
        VoiceAction { t_ms, kind: "el.select".into(), target: Target { id: id.into(), label: "Login".into(), kind: "rect".into() }, ..Default::default() }
    }

    fn seq(items: &[TimelineItem]) -> Vec<String> {
        items
            .iter()
            .map(|i| match i {
                TimelineItem::Word(w) => w.w.clone(),
                TimelineItem::Action(..) => "ACT".into(),
            })
            .collect()
    }

    fn label(id: &str, label: &str) -> LabelRef {
        LabelRef { id: Some(id.into()), label: label.into() }
    }

    fn pairs(f: &[LabelFix]) -> Vec<(String, String)> {
        f.iter().map(|f| (f.from.clone(), f.to.clone())).collect()
    }

    #[test]
    fn merge_action_goes_after_last_word_with_start_le_t() {
        let words = [w("a", 0), w("b", 500), w("c", 1000)];
        let actions = [act(500.0, "r1"), act(1200.0, "r1")];
        let (items, d) = merge(&words, &actions);
        assert_eq!(seq(&items), ["a", "b", "ACT", "c", "ACT"]);
        assert_eq!(
            d[0],
            Decision::Merge {
                t: 500,
                action: 0,
                kind: "el.select".into(),
                after: Some(WordRef { w: "b".into(), s: 500 }),
                rule: "after the last word that starts at or before the action".into()
            }
        );
    }

    #[test]
    fn merge_sorts_unsorted_input_keeps_leading_and_trailing() {
        let words = [w("b", 500), w("a", 0)];
        let actions = [act(900.0, "r1"), act(-5.0, "r1")];
        let (items, d) = merge(&words, &actions);
        assert_eq!(seq(&items), ["ACT", "a", "b", "ACT"]);
        // The first decision is for the earliest action (index 1 in the input).
        assert!(matches!(&d[0], Decision::Merge { action: 1, after: None, rule, .. } if rule == "before the first word"));
        let (_, d) = merge(&[], &actions);
        assert!(matches!(&d[0], Decision::Merge { rule, .. } if rule == "no words"));
    }

    #[test]
    fn markdown_groups_words_between_actions() {
        let words = [w("make", 1200), w("this", 1500), w("bigger", 2000)];
        let actions = [act(1800.0, "r1")];
        let (items, _) = merge(&words, &actions);
        let (md, _, _) = render(&items, &[]);
        assert_eq!(md, ["[00:01.2] \"make this\"", "[00:01.8] → selected rect \"Login\" (#r1)", "[00:02.0] \"bigger\""].join("\n"));
    }

    #[test]
    fn markdown_move_and_label_fixes() {
        let mv = VoiceAction {
            t_ms: 3400.0,
            kind: "el.move".into(),
            target: Target { id: "r12".into(), label: "Login".into(), kind: "rect".into() },
            detail: serde_json::json!({ "fromX": 10, "fromY": 20, "toX": 250, "toY": 20 }),
            ..Default::default()
        };
        let actions = [mv];
        let (items, _) = merge(&[], &actions);
        let fix = LabelFix { from: "log in".into(), to: "Login".into(), id: Some("r12".into()), score: 0.0, start_ms: 0 };
        let (md, _, _) = render(&items, &[fix]);
        assert!(md.contains("[00:03.4] → moved #r12 (+240, +0)"), "{md}");
        assert!(md.contains("- \"log in\" → \"Login\" (#r12)"), "{md}");
    }

    #[test]
    fn markdown_uses_the_frontend_text_and_a_generic_fallback() {
        let mut a = act(100.0, "n7");
        a.kind = "canvas.pin".into();
        a.target.kind = "note".into();
        a.target.label = "API notes".into();
        assert_eq!(describe_action(&a), "canvas.pin note \"API notes\" (#n7)");
        a.text = Some("pinned the note \"API notes\"".into());
        assert_eq!(describe_action(&a), "pinned the note \"API notes\"");
    }

    /// Pinned with `voiceAction.test.ts`: the live text says what the Agent gets.
    #[test]
    fn describes_a_panel_switch() {
        let a = VoiceAction {
            t_ms: 0.0,
            kind: "panel.switch".into(),
            target: Target { id: "side-chats".into(), label: "Side chats".into(), kind: "panel".into() },
            detail: serde_json::json!({ "from": "Files", "to": "Side chats" }),
            ..Default::default()
        };
        assert_eq!(describe_action(&a), "switched panel \"Files\" → \"Side chats\"");
    }

    #[test]
    fn people_see_no_element_ids_but_the_agent_does() {
        let a = |kind: &str, detail: serde_json::Value| VoiceAction {
            kind: kind.into(),
            target: Target { id: "rect_mxiq".into(), label: "banana".into(), kind: "rect".into() },
            detail,
            ..Default::default()
        };
        let cases = [
            (a("el.select", serde_json::json!({})), "selected rect \"banana\" (#rect_mxiq)", "selected rect \"banana\""),
            (
                a("el.move", serde_json::json!({"fromX": 0, "toX": 40, "fromY": 0, "toY": -12})),
                "moved #rect_mxiq (+40, -12)",
                "moved rect \"banana\" (+40, -12)",
            ),
            (a("el.color", serde_json::json!({"from": "white", "to": "blue"})), "colored #rect_mxiq white -> blue", "colored rect \"banana\" white -> blue"),
            (
                a("el.edit", serde_json::json!({"before": "banana", "after": "apple"})),
                "edited #rect_mxiq label \"banana\" -> \"apple\"",
                "edited rect label \"banana\" -> \"apple\"",
            ),
            (a("el.delete", serde_json::json!({})), "deleted rect \"banana\" (#rect_mxiq)", "deleted rect \"banana\""),
        ];
        for (action, agent, people) in cases {
            assert_eq!(describe_action(&action), agent);
            assert_eq!(describe_action_for_people(&action), people);
        }
    }

    #[test]
    fn lines_follow_the_markdown() {
        let fw = |w: &str, s: u64| FinalWord { w: w.into(), s, e: s + 200, clamped: false };
        let decisions = vec![Decision::Final {
            utt: 1,
            t: 3000,
            start: 0,
            end: 3000,
            decode_ms: 5,
            text: "make this bigger".into(),
            words: vec![fw("make", 0), fw("this", 500), fw("bigger", 2000)],
        }];
        let mut second = act(2500.0, "r2");
        second.target.label = "Notes".into();
        let actions = [act(700.0, "r1"), second];
        let t = build(&decisions, &actions, &[], &[]);
        let rows: Vec<(u64, Option<usize>, &str)> = t.lines.iter().map(|l| (l.t_ms, l.action, l.text.as_str())).collect();
        assert_eq!(
            rows,
            [(0, None, "make this"), (700, Some(0), "selected rect \"Login\" (#r1)"), (2000, None, "bigger"), (2500, Some(1), "selected rect \"Notes\" (#r2)")]
        );
        assert_eq!(t.lines[1].action_kind.as_deref(), Some("el.select"));
    }

    #[test]
    fn fmt_time_rounds_down_to_tenths() {
        assert_eq!(fmt_time(0.0), "00:00.0");
        assert_eq!(fmt_time(65_450.0), "01:05.4");
        assert_eq!(fmt_time(-3.0), "00:00.0");
    }

    #[test]
    fn label_fix_two_word_phrase_and_near_typo() {
        let words = [w("open", 0), w("log", 300), w("in.", 600), w("the", 900), w("databse", 1200)];
        let fixes = suggest_label_fixes(&words, &[label("r1", "Login"), label("r2", "Database")], LABEL_FIX_THRESHOLD);
        let p = pairs(&fixes);
        assert!(p.contains(&("log in".into(), "Login".into())), "{p:?}");
        assert!(p.contains(&("databse".into(), "Database".into())), "{p:?}");
    }

    #[test]
    fn label_fix_exact_match_and_unrelated_words_give_nothing() {
        let words = [w("login", 0), w("banana", 300)];
        assert!(suggest_label_fixes(&words, &[label("r1", "Login")], LABEL_FIX_THRESHOLD).is_empty());
    }

    #[test]
    fn label_fix_none_next_to_an_exact_label_or_for_stopword_phrases() {
        let words =
            [w("Move", 0), w("it", 200), w("to", 400), w("API", 600), w("notes.", 800), w("Open", 1000), w("the", 1200), w("Changes", 1400), w("panel.", 1600)];
        let labels = [label("n1", "API notes"), label("t1", "Write API notes"), label("p1", "Changes")];
        assert_eq!(suggest_label_fixes(&words, &labels, LABEL_FIX_THRESHOLD), vec![]);
    }

    #[test]
    fn label_fix_joined_words_still_match_a_two_word_label() {
        let words = [w("the", 0), w("Signupflow", 300)];
        let fixes = suggest_label_fixes(&words, &[label("r3", "Signup flow")], LABEL_FIX_THRESHOLD);
        assert_eq!(pairs(&fixes), vec![("Signupflow".to_string(), "Signup flow".to_string())]);
    }

    #[test]
    fn agent_output_drops_filler_words() {
        let words = [w("Could", 0), w("you", 100), w("uh", 200), w("change", 300), w("this", 400), w("äh,", 500), w("box?", 600)];
        let refs: Vec<&TimelineWord> = words.iter().collect();
        let (text, fillers) = join_words(&refs);
        assert_eq!(text, "Could you change this, box?");
        assert_eq!(fillers.iter().map(|w| w.w.as_str()).collect::<Vec<_>>(), ["uh", "äh,"]);
        let only = [w("Uh.", 0)];
        assert_eq!(join_words(&only.iter().collect::<Vec<_>>()).0, "");
        for f in ["um", "Ähm", "hmm...", "euh", "MHM"] {
            assert!(is_filler(f), "{f}");
        }
        assert!(!is_filler("umbrella"));
    }

    #[test]
    fn build_from_decisions() {
        let fw = |w: &str, s: u64| FinalWord { w: w.into(), s, e: s + 200, clamped: false };
        let decisions = vec![
            Decision::Vad { t: 0, at: 0, speaking: true, p: 0.9 },
            Decision::Final {
                utt: 1,
                t: 2000,
                start: 0,
                end: 2000,
                decode_ms: 50,
                text: "Make um this bigger".into(),
                words: vec![fw("Make", 1200), fw("um", 1350), fw("this", 1500), fw("bigger", 2000)],
            },
        ];
        let actions = [act(1800.0, "r1")];
        let t = build(&decisions, &actions, &[label("r1", "Login")], &[]);
        assert_eq!(t.markdown, "[00:01.2] \"Make this\"\n[00:01.8] → selected rect \"Login\" (#r1)\n[00:02.0] \"bigger\"");
        assert!(matches!(t.decisions[0], Decision::Merge { action: 0, .. }));
        assert_eq!(t.decisions[1], Decision::Filler { t: 1350, utt: 1, word: "um".into() });
    }

    #[test]
    fn action_json_shape() {
        let line = r#"{"t_ms":1800.5,"kind":"el.select","target":{"id":"r1","label":"Login","type":"rect"},"detail":{},"perf_ms":12345.6}"#;
        let a: VoiceAction = serde_json::from_str(line).expect("parse");
        assert_eq!(a.target.kind, "rect");
        assert_eq!(a.perf_ms, Some(12345.6));
        let minimal: VoiceAction = serde_json::from_str(r#"{"t_ms":1,"kind":"x"}"#).expect("parse");
        assert_eq!(minimal.target, Target::default());
    }

    #[test]
    fn heard_puts_each_pass_in_place_of_its_finals() {
        let fw = |w: &str, s: u64| FinalWord { w: w.into(), s, e: s + 100, clamped: false };
        let fin = |utt: u32, start: u64, text: &str, words: Vec<FinalWord>| Decision::Final {
            utt,
            t: 0,
            start,
            end: start + 900,
            decode_ms: 0,
            text: text.into(),
            words,
        };
        let d = vec![
            fin(1, 0, "make this", vec![fw("make", 100), fw("this", 300)]),
            fin(2, 1000, "and then yeah.", vec![fw("and", 1100), fw("then", 1200), fw("yeah.", 1300)]),
            fin(3, 3000, "bigger", vec![fw("bigger", 3100)]),
            Decision::Pass {
                t: 2000,
                utts: vec![1, 2],
                from: 0,
                to: 1900,
                decode_ms: 0,
                text: "make this in Linear.".into(),
                words: vec![fw("make", 100), fw("this", 300), fw("in", 1100), fw("Linear.", 1300)],
            },
        ];
        assert_eq!(text_from(&d), "make this in Linear. bigger");
        // Pass words belong to the utterance they fall in.
        let w: Vec<(u32, String)> = words_from(&d).into_iter().map(|w| (w.utt, w.w)).collect();
        let want = [(1, "make"), (1, "this"), (2, "in"), (2, "Linear."), (3, "bigger")].map(|(u, s)| (u, s.to_string()));
        assert_eq!(w, want);
        // Without a pass: the finals, as before.
        assert_eq!(text_from(&d[..3]), "make this and then yeah. bigger");
        // A line of a newer kind reads as `Unknown` in an older build; `pass` reads back as itself.
        let line = d[3].to_line();
        assert!(line.starts_with(r#"{"k":"pass""#), "{line}");
        assert_eq!(serde_json::from_str::<Decision>(&line).expect("parse"), d[3]);
    }

    #[test]
    fn word_list_fixes_near_matches_in_text_and_timeline() {
        let fw = |w: &str, s: u64| FinalWord { w: w.into(), s, e: s + 100, clamped: false };
        let d = vec![Decision::Final {
            utt: 1,
            t: 0,
            start: 0,
            end: 3000,
            decode_ms: 0,
            text: "Store it in Tirso, not torso. Use turso and Super base.".into(),
            words: ["Store", "it", "in", "Tirso,", "not", "torso.", "Use", "turso", "and", "Super", "base."]
                .iter()
                .enumerate()
                .map(|(i, w)| fw(w, i as u64 * 200))
                .collect(),
        }];
        let dict = vec!["Turso".to_string(), "Supabase".to_string(), " ".to_string()];
        let t = build(&d, &[], &[], &dict);
        let fixes: Vec<(&str, &str)> =
            t.decisions.iter().filter_map(|d| if let Decision::WordFix { from, to, .. } = d { Some((from.as_str(), to.as_str())) } else { None }).collect();
        assert_eq!(fixes, [("Tirso", "Turso"), ("torso", "Turso"), ("turso", "Turso"), ("Super base", "Supabase")]);
        assert_eq!(t.markdown, "[00:00.0] \"Store it in Turso, not Turso. Use Turso and Supabase.\"");
        // The editor text, from the decisions with the fixes.
        let all = [d.as_slice(), &t.decisions].concat();
        assert_eq!(text_from(&all), "Store it in Turso, not Turso. Use Turso and Supabase.");
        // Again over decisions that have the fixes: nothing more to fix.
        assert!(build(&all, &[], &[], &dict).decisions.iter().all(|d| !matches!(d, Decision::WordFix { .. })));
        // No list: no fix.
        assert_eq!(build(&d, &[], &[], &[]).markdown, "[00:00.0] \"Store it in Tirso, not torso. Use turso and Super base.\"");
    }

    #[test]
    fn word_fixes_leave_other_words() {
        let tw = |w: &str| TimelineWord { utt: 1, w: w.into(), start_ms: 0, end_ms: 0 };
        let words: Vec<TimelineWord> = ["The", "tour", "is", "turbo", "and", "Trust"].map(tw).to_vec();
        let f = word_fixes(&words, &["Turso".to_string()]);
        assert!(f.is_empty(), "{f:?}");
        // A list word shorter than 4 letters is never used.
        assert!(word_fixes(&[tw("ape")], &["API".to_string()]).is_empty());
    }

    fn fixed(d: &[Decision], dict: &[&str]) -> (String, String, String) {
        let dict: Vec<String> = dict.iter().map(|s| s.to_string()).collect();
        let t = build(d, &[], &[], &dict);
        let all = [d, t.decisions.as_slice()].concat();
        // The prompt step builds the timeline again over the stored decisions.
        (t.markdown, text_from(&all), build(&all, &[], &[], &dict).markdown)
    }

    fn final_of(utt: u32, start: u64, ws: &[&str]) -> Decision {
        let words = ws
            .iter()
            .enumerate()
            .map(|(i, w)| FinalWord { w: (*w).into(), s: start + i as u64 * 200, e: start + i as u64 * 200 + 100, clamped: false })
            .collect();
        Decision::Final { utt, t: 0, start, end: start + 900, decode_ms: 0, text: ws.join(" "), words }
    }

    #[test]
    fn short_list_words_fix_only_case() {
        let (md, text, _) = fixed(&[final_of(1, 0, &["make", "a", "note,", "take", "a", "rest", "in", "rust."])], &["Mike", "Nate", "Rust"]);
        assert_eq!(md, "[00:00.0] \"make a note, take a rest in Rust.\"");
        assert_eq!(text, "make a note, take a rest in Rust.");
    }

    #[test]
    fn list_words_with_punctuation_are_not_doubled() {
        let (md, text, again) = fixed(&[final_of(1, 0, &["yahoo!", "and", "supabase/lite", "and", "yahoo."])], &["Yahoo!", "@supabase/lite"]);
        assert_eq!(md, "[00:00.0] \"Yahoo! and supabase/lite and Yahoo!\"");
        assert_eq!(text, "Yahoo! and supabase/lite and Yahoo!");
        assert_eq!(again, md);
    }

    #[test]
    fn word_fixes_stay_inside_an_utterance() {
        let (md, text, _) = fixed(&[final_of(1, 0, &["use", "Super"]), final_of(2, 5000, &["base", "now."])], &["Supabase"]);
        assert_eq!(md, "[00:00.0] \"use Super base now.\"");
        assert_eq!(text, "use Super base now.");
    }
}
