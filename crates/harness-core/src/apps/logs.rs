//! An App's log: the last 256 KB of lines its process printed, its page logged and the Harness
//! wrote, in memory only. ANSI codes are stripped; each line has a `seq` that keeps growing.

use std::collections::VecDeque;

use crate::api::{AppLogLine, AppLogSource};

const CAP: usize = 256 * 1024;
/// Longer lines are cut.
const MAX_LINE: usize = 8 * 1024;
/// What each line costs beyond its text, so empty lines also count toward `CAP`.
const LINE_COST: usize = 64;

#[derive(Default)]
pub(super) struct Logs {
    lines: VecDeque<AppLogLine>,
    bytes: usize,
    next: u64,
}

impl Logs {
    /// Adds one line (a trailing newline is dropped; a `\r` progress line keeps its last part).
    pub(super) fn push(&mut self, source: AppLogSource, text: &str) {
        let text = text.trim_end_matches(['\n', '\r']);
        let text = text.rsplit('\r').next().unwrap_or(text);
        let mut text = strip_ansi(text);
        if text.len() > MAX_LINE {
            text.truncate(text.floor_char_boundary(MAX_LINE));
            text.push_str(" [cut]");
        }
        self.bytes += text.len() + LINE_COST;
        self.lines.push_back(AppLogLine { seq: self.next, source, text });
        self.next += 1;
        while self.bytes > CAP
            && let Some(old) = self.lines.pop_front()
        {
            self.bytes -= old.text.len() + LINE_COST;
        }
    }

    /// Lines with `seq >= from`, and the `from` of the next read.
    pub(super) fn read(&self, from: u64) -> (Vec<AppLogLine>, u64) {
        (self.lines.iter().filter(|l| l.seq >= from).cloned().collect(), self.next)
    }

    /// The last `n` lines, of `source` only when given.
    pub(super) fn tail(&self, n: usize, source: Option<AppLogSource>) -> Vec<AppLogLine> {
        let mut out: Vec<AppLogLine> = self.lines.iter().rev().filter(|l| source.is_none_or(|s| l.source == s)).take(n).cloned().collect();
        out.reverse();
        out
    }
}

/// Removes ANSI escape sequences (CSI, OSC and two-byte ones) and control characters but tab.
pub(crate) fn strip_ansi(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\x1b' {
            match chars.next() {
                // CSI: parameters, then a final byte in @..~.
                Some('[') => {
                    for c in chars.by_ref() {
                        if ('@'..='~').contains(&c) {
                            break;
                        }
                    }
                }
                // OSC: up to BEL or ESC \.
                Some(']') => {
                    while let Some(c) = chars.next() {
                        if c == '\x07' {
                            break;
                        }
                        if c == '\x1b' {
                            chars.next_if_eq(&'\\');
                            break;
                        }
                    }
                }
                // Character set: ESC ( B and the like.
                Some('(' | ')') => {
                    chars.next();
                }
                _ => {}
            }
        } else if c == '\t' || !c.is_control() {
            out.push(c);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_colors_and_titles() {
        assert_eq!(strip_ansi("\x1b[32m  VITE\x1b[0m ready\x1b]0;title\x07!\tok\x1b(B"), "  VITE ready!\tok");
    }

    #[test]
    fn keeps_the_newest_lines_within_the_cap() {
        let mut logs = Logs::default();
        let line = "x".repeat(1000);
        for _ in 0..1000 {
            logs.push(AppLogSource::Stdout, &line);
        }
        let (lines, next) = logs.read(0);
        assert_eq!(next, 1000);
        assert!(lines.len() < 300 && lines.last().is_some_and(|l| l.seq == 999));
        assert_eq!(logs.read(999).0.len(), 1);
        logs.push(AppLogSource::Harness, "done\r\n");
        assert_eq!(logs.tail(5, Some(AppLogSource::Harness)).iter().map(|l| l.text.as_str()).collect::<Vec<_>>(), ["done"]);
        logs.push(AppLogSource::Stdout, "10%\r50%\r100%");
        assert_eq!(logs.tail(1, None)[0].text, "100%");
    }

    #[test]
    fn empty_and_color_only_lines_count_toward_the_cap() {
        let mut logs = Logs::default();
        for _ in 0..100_000 {
            logs.push(AppLogSource::Stdout, "\x1b[0m");
        }
        assert!(logs.lines.len() <= CAP / LINE_COST, "{}", logs.lines.len());
        assert_eq!(logs.read(0).1, 100_000);
    }
}
