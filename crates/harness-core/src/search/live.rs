//! Live hits: a plain, case-insensitive (ASCII) substring scan over in-memory buffers (open
//! Terminals, running Apps). Nothing of it is indexed: the output is gone when the shell or App
//! ends (ADR 0037).

/// Lines of context before and after a hit line.
const CONTEXT: usize = 2;
/// Longest piece of a line shown in a snippet.
const MAX_LINE: usize = 300;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LiveMatch {
    /// The hit line with up to 2 lines before and after, joined by `\n`.
    pub snippet: String,
    /// The matched words in `snippet`, `[start, end)` in UTF-16 code units.
    pub ranges: Vec<[u32; 2]>,
}

/// The words and `"phrases"` of a query (`query::terms`, the split the index uses too),
/// lowercased (ASCII). Empty: no live search.
pub fn needles(query: &str) -> Vec<String> {
    super::query::terms(query).into_iter().map(|(t, _)| t.trim().to_ascii_lowercase()).collect()
}

/// Terminal output as lines: ANSI codes stripped, a `\r` progress line keeps its last part.
pub fn terminal_lines(bytes: &[u8]) -> Vec<String> {
    String::from_utf8_lossy(bytes)
        .split('\n')
        .map(|l| {
            let l = l.trim_end_matches('\r');
            crate::apps::strip_ansi(l.rsplit('\r').next().unwrap_or(l))
        })
        .collect()
}

/// Lines that hold every needle, newest last; at most `cap`, the newest ones.
pub fn scan<S: AsRef<str>>(lines: &[S], needles: &[String], cap: usize) -> Vec<LiveMatch> {
    if needles.is_empty() || cap == 0 {
        return Vec::new();
    }
    let mut out = Vec::new();
    for i in (0..lines.len()).rev() {
        let line = lines[i].as_ref();
        let lower = line.to_ascii_lowercase();
        if !needles.iter().all(|n| lower.contains(n.as_str())) {
            continue;
        }
        out.push(snippet(lines, i, &lower, needles));
        if out.len() >= cap {
            break;
        }
    }
    out.reverse();
    out
}

fn cut(s: &str, max: usize) -> &str {
    &s[..s.floor_char_boundary(max.min(s.len()))]
}

fn snippet<S: AsRef<str>>(lines: &[S], i: usize, lower: &str, needles: &[String]) -> LiveMatch {
    let mut snippet = String::new();
    for l in &lines[i.saturating_sub(CONTEXT)..i] {
        snippet.push_str(cut(l.as_ref(), MAX_LINE));
        snippet.push('\n');
    }
    let line = lines[i].as_ref();
    // A long line: a window around the first match.
    let first = needles.iter().filter_map(|n| lower.find(n.as_str())).min().unwrap_or(0);
    let start = if line.len() > MAX_LINE { line.floor_char_boundary(first.saturating_sub(MAX_LINE / 3)) } else { 0 };
    let end = line.floor_char_boundary((start + MAX_LINE).min(line.len()));
    if start > 0 {
        snippet.push('…');
    }
    let base = snippet.len();
    snippet.push_str(&line[start..end]);
    let window = &lower[start..end];
    let mut found: Vec<(usize, usize)> = Vec::new();
    for n in needles {
        let mut from = 0;
        while let Some(p) = window[from..].find(n.as_str()) {
            found.push((from + p, from + p + n.len()));
            from += p + n.len();
        }
    }
    found.sort_unstable();
    let mut ranges: Vec<[u32; 2]> = Vec::new();
    let utf16 = |byte: usize| snippet[..byte].encode_utf16().count() as u32;
    for (s, e) in found {
        let (s, e) = (utf16(base + s), utf16(base + e));
        match ranges.last_mut() {
            Some(last) if s <= last[1] => last[1] = last[1].max(e),
            _ => ranges.push([s, e]),
        }
    }
    if end < line.len() {
        snippet.push('…');
    }
    for l in lines.iter().skip(i + 1).take(CONTEXT) {
        snippet.push('\n');
        snippet.push_str(cut(l.as_ref(), MAX_LINE));
    }
    LiveMatch { snippet, ranges }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_lines_with_every_word_and_gives_context() {
        let lines = ["$ bun run dev", "starting", "Error: listen EADDRINUSE: address already in use :::5173", "    at Server.listen", "exit 1", "$"];
        let hits = scan(&lines, &needles("eaddrinuse 5173"), 5);
        assert_eq!(hits.len(), 1);
        let h = &hits[0];
        assert!(h.snippet.starts_with("$ bun run dev\nstarting\nError"), "{:?}", h.snippet);
        assert!(h.snippet.ends_with("exit 1"));
        let utf16: Vec<u16> = h.snippet.encode_utf16().collect();
        let words: Vec<String> = h.ranges.iter().map(|[s, e]| String::from_utf16(&utf16[*s as usize..*e as usize]).unwrap()).collect();
        assert_eq!(words, ["EADDRINUSE", "5173"]);
    }

    #[test]
    fn keeps_the_newest_hits_up_to_the_cap() {
        let lines: Vec<String> = (0..20).map(|i| format!("port {i}")).collect();
        let hits = scan(&lines, &needles("PORT"), 5);
        assert_eq!(hits.len(), 5);
        assert!(hits[4].snippet.contains("port 19"));
    }

    #[test]
    fn terminal_bytes_lose_colors_and_carriage_returns() {
        let lines = terminal_lines(b"\x1b[31mred\x1b[0m line\r\n10%\r100%\r\nlast");
        assert_eq!(lines, ["red line", "100%", "last"]);
    }

    #[test]
    fn needles_are_the_words_the_index_query_looks_for() {
        // `&` has no token: the index does not ask for it, so a live line need not hold it.
        assert_eq!(needles("a & b"), ["a", "b"]);
        assert_eq!(super::super::query::fts_query("a & b").as_deref(), Some(r#""a" "b""#));
        assert_eq!(scan(&["a and b"], &needles("a & b"), 5).len(), 1);
        // A control character splits words, as in the index query; no word is lost.
        assert_eq!(needles("port\u{1}5173"), ["port", "5173"]);
        assert_eq!(super::super::query::fts_query("port\u{1}5173").as_deref(), Some(r#""port" "5173"*"#));
        assert_eq!(needles("\"Dev  Server\" -- PORT"), ["dev  server", "port"]);
        assert!(needles("&& ::").is_empty());
    }

    #[test]
    fn no_needles_no_hits() {
        assert!(needles("  \"\" ").is_empty());
        assert!(scan(&["x"], &[], 5).is_empty());
    }
}
