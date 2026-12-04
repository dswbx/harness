//! Chunks for semantic search (v2): document bodies split into pieces small enough for the
//! embedding model (it reads at most 512 tokens). Pure: no database here.
//!
//! Each chunk is a byte range into `docs.body` (for the snippet of a hit) and the text that is
//! embedded. Messages and Tasks are cut into windows of about `WINDOW` bytes that overlap by
//! about `OVERLAP`, at a paragraph end if one is in the second half of the window, else at a
//! sentence end, else at whitespace. Markdown Panels and Shared Artifacts are split at headings
//! first; the embedded text starts with the heading path, for example `Release notes › Install ›
//! macOS`, so a section is found by the words of its headings too. Other files get their title.
//!
//! Example: a 4000-byte agent message gives three chunks, about 0..1600, 1400..3000, 2800..4000.

use super::extract::Kind;

/// Most bytes of body in one chunk. About 400 tokens of English text; text with more bytes per
/// character (CJK) has fewer characters, which also keeps it below the model's 512 tokens.
pub const WINDOW: usize = 1600;
/// Bytes a window repeats from the end of the one before, so a sentence at a cut is whole in one.
pub const OVERLAP: usize = 200;
/// Bodies with fewer characters (after trimming) get no chunks.
pub const MIN_CHARS: usize = 20;
/// Most chunks of one document: the rest of a very long file is found by full text only.
pub const MAX_CHUNKS: usize = 128;
/// Between the parts of a heading path.
pub const PATH_SEP: &str = " › ";

/// One piece of a document: `body[start..end]`, and the text to embed (that slice, after the
/// heading path for files).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Chunk {
    pub start: usize,
    pub end: usize,
    pub text: String,
}

/// The kinds that get vectors: messages, Panels, Shared Artifacts, Tasks. Not Session rows
/// (titles and folder names are short; full text finds them).
pub fn embeddable(kind: Kind) -> bool {
    !matches!(kind, Kind::Session)
}

/// The kinds of `embeddable`, as SQL (`'user_message', ...`) for `IN (...)`.
pub fn embeddable_sql() -> String {
    Kind::ALL.iter().filter(|k| embeddable(**k)).map(|k| format!("'{}'", k.as_str())).collect::<Vec<_>>().join(", ")
}

/// The chunks of a document. `path` is the Panel file name (`.md` files are Markdown); a Shared
/// Artifact is Markdown when it has a heading line.
pub fn chunks(kind: Kind, title: &str, path: Option<&str>, body: &str) -> Vec<Chunk> {
    if !embeddable(kind) || body.trim().chars().count() < MIN_CHARS {
        return Vec::new();
    }
    let mut out = Vec::new();
    match kind {
        Kind::UserMessage | Kind::AgentMessage => push_windows(body, 0, body.len(), "", &mut out),
        Kind::Panel | Kind::SharedArtifact => {
            // A Panel's title is its file name: `notes.md` reads as `notes`.
            let title = match kind {
                Kind::Panel => title.rsplit_once('.').map_or(title, |(stem, _)| stem),
                _ => title,
            };
            let markdown = match kind {
                Kind::Panel => path.is_some_and(|p| p.ends_with(".md")),
                _ => sections(body).iter().any(|s| !s.headings.is_empty()),
            };
            if markdown {
                for s in sections(body) {
                    if body[s.content..s.end].trim().is_empty() {
                        continue;
                    }
                    push_windows(body, s.start, s.end, &heading_path(title, &s.headings), &mut out);
                }
            } else {
                push_windows(body, 0, body.len(), title.trim(), &mut out);
            }
        }
        Kind::Task => push_windows(body, 0, body.len(), title.trim(), &mut out),
        Kind::Session => {}
    }
    out.truncate(MAX_CHUNKS);
    out
}

/// `Title › H1 › H2`; an H1 that repeats the title is left out.
fn heading_path(title: &str, headings: &[String]) -> String {
    let title = title.trim();
    let mut parts: Vec<&str> = Vec::new();
    if !title.is_empty() {
        parts.push(title);
    }
    for (i, h) in headings.iter().enumerate() {
        if i == 0 && h.eq_ignore_ascii_case(title) {
            continue;
        }
        parts.push(h);
    }
    parts.join(PATH_SEP)
}

/// A Markdown section: from its heading line (`start`; 0 for the text before the first heading)
/// to the next heading; `content` is where the text after the heading line starts.
struct Section {
    start: usize,
    content: usize,
    end: usize,
    /// The heading texts above and of this section, outermost first.
    headings: Vec<String>,
}

/// Splits Markdown at ATX headings (`# `..`###### `), not inside fenced code blocks.
fn sections(body: &str) -> Vec<Section> {
    let mut out = vec![Section { start: 0, content: 0, end: body.len(), headings: Vec::new() }];
    let mut stack: Vec<(usize, String)> = Vec::new();
    let mut fence = false;
    let mut pos = 0;
    for line in body.split_inclusive('\n') {
        let start = pos;
        pos += line.len();
        let t = line.trim_start();
        if t.starts_with("```") || t.starts_with("~~~") {
            fence = !fence;
            continue;
        }
        if fence {
            continue;
        }
        let Some((level, text)) = heading(t) else { continue };
        while stack.last().is_some_and(|(l, _)| *l >= level) {
            stack.pop();
        }
        stack.push((level, text));
        if let Some(last) = out.last_mut() {
            last.end = start;
        }
        out.push(Section { start, content: pos, end: body.len(), headings: stack.iter().map(|(_, t)| t.clone()).collect() });
    }
    out
}

/// `(level, text)` of a heading line.
fn heading(line: &str) -> Option<(usize, String)> {
    let level = line.bytes().take_while(|b| *b == b'#').count();
    if !(1..=6).contains(&level) {
        return None;
    }
    let rest = &line[level..];
    if !rest.starts_with([' ', '\t']) {
        return None;
    }
    let text = rest.trim().trim_end_matches('#').trim();
    (!text.is_empty()).then(|| (level, text.to_owned()))
}

/// Windows over `body[start..end]`, each a chunk with `prefix` before its text.
fn push_windows(body: &str, start: usize, end: usize, prefix: &str, out: &mut Vec<Chunk>) {
    let mut push = |a: usize, b: usize| {
        let slice = &body[a..b];
        if slice.trim().is_empty() {
            return;
        }
        let text = if prefix.is_empty() { slice.to_owned() } else { format!("{prefix}\n\n{slice}") };
        out.push(Chunk { start: a, end: b, text });
    };
    let mut pos = start;
    let mut n = 0;
    while pos < end && n < MAX_CHUNKS {
        n += 1;
        if end - pos <= WINDOW {
            push(pos, end);
            return;
        }
        let limit = body.floor_char_boundary(pos + WINDOW);
        let cut = cut_point(&body[pos..limit]).map_or(limit, |c| pos + c);
        push(pos, cut);
        // Back by `OVERLAP`, then forward to the next word.
        let back = body.ceil_char_boundary(cut.saturating_sub(OVERLAP).max(pos + 1));
        let next = body[back..cut].find(char::is_whitespace).map_or(back, |i| {
            let ws = back + i;
            ws + body[ws..].chars().next().map_or(1, char::len_utf8)
        });
        pos = next.max(pos + 1);
        pos = body.ceil_char_boundary(pos);
    }
}

/// Where to end a window (bytes into `w`), in its second half: after a paragraph, else after a
/// sentence, else at whitespace. `None`: no such place (one long word).
fn cut_point(w: &str) -> Option<usize> {
    let half = w.len() / 2;
    if let Some(i) = w.rfind("\n\n").filter(|i| *i >= half) {
        return Some(i + 2);
    }
    let mut after: Option<char> = None;
    for (i, c) in w.char_indices().rev() {
        if i < half {
            break;
        }
        if matches!(c, '.' | '!' | '?') && after.is_some_and(char::is_whitespace) {
            return Some(i + 1);
        }
        if matches!(c, '。' | '！' | '？') {
            return Some(i + c.len_utf8());
        }
        after = Some(c);
    }
    w.rfind(char::is_whitespace).filter(|i| *i >= half && *i > 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn words(n: usize) -> String {
        (0..n).map(|i| format!("word{i}")).collect::<Vec<_>>().join(" ")
    }

    /// Every byte of `body` (except whitespace) is in some chunk, and chunks are valid slices.
    fn covers(body: &str, chunks: &[Chunk]) {
        let mut seen = vec![false; body.len()];
        for c in chunks {
            assert!(body.is_char_boundary(c.start) && body.is_char_boundary(c.end), "{c:?}");
            assert!(c.end - c.start <= WINDOW);
            seen[c.start..c.end].iter_mut().for_each(|s| *s = true);
        }
        for (i, b) in body.bytes().enumerate() {
            assert!(seen[i] || b.is_ascii_whitespace(), "byte {i} is in no chunk");
        }
    }

    #[test]
    fn short_bodies_and_session_rows_get_no_chunks() {
        assert!(chunks(Kind::AgentMessage, "", None, "   ok, done here.  ").is_empty());
        assert!(chunks(Kind::Session, "A title", None, &words(50)).is_empty());
        let one = chunks(Kind::UserMessage, "", None, "where does the dev server bind its port?");
        assert_eq!(one.len(), 1);
        assert_eq!(one[0].text, "where does the dev server bind its port?");
    }

    #[test]
    fn long_messages_overlap_and_cover_everything() {
        let body = words(2000);
        let c = chunks(Kind::AgentMessage, "", None, &body);
        assert!(c.len() >= body.len() / WINDOW, "{}", c.len());
        covers(&body, &c);
        for w in c.windows(2) {
            assert!(w[1].start < w[0].end, "windows overlap");
            assert!(w[0].end - w[1].start <= OVERLAP);
            // A window starts at a word.
            assert!(body[w[1].start..].starts_with("word"), "{:?}", &body[w[1].start..w[1].start + 10]);
        }
    }

    #[test]
    fn cuts_prefer_paragraphs_then_sentences() {
        let para = format!("{}.\n\n{}", "a".repeat(1000), words(300));
        let c = chunks(Kind::AgentMessage, "", None, &para);
        assert_eq!(c[0].end, 1003, "after the blank line");
        let sentences = format!("{}. {}", "b ".repeat(500), words(300));
        let c = chunks(Kind::AgentMessage, "", None, &sentences);
        assert_eq!(&sentences[c[0].end - 1..c[0].end], ".");
    }

    #[test]
    fn utf8_text_is_cut_at_char_boundaries() {
        for unit in ["Grüße aus Zürich ", "😀🎉 ", "日本語の文章です。", "ä"] {
            let body = unit.repeat(3000 / unit.len() + 400);
            let c = chunks(Kind::Task, "Ünïcödé task", None, &body);
            assert!(c.len() > 1, "{unit}");
            covers(&body, &c);
            assert!(c[0].text.starts_with("Ünïcödé task\n\n"));
        }
    }

    #[test]
    fn markdown_is_split_at_headings_with_the_path_first() {
        let body = "# Release notes\nIntro text that is long enough.\n\n## Install\n### macOS\nDrag the app into the Applications folder.\n```\n# not a heading\n```\n## Empty\n\n## Usage\nPress the shortcut to open the overlay.\n";
        let c = chunks(Kind::Panel, "Release notes", Some("notes.md"), body);
        let got: Vec<(&str, &str)> = c.iter().map(|c| (c.text.split("\n\n").next().unwrap_or(""), body[c.start..c.end].lines().next().unwrap_or(""))).collect();
        assert_eq!(got, [("Release notes", "# Release notes"), ("Release notes › Install › macOS", "### macOS"), ("Release notes › Usage", "## Usage"),]);
        assert!(body[c[1].start..c[1].end].contains("# not a heading"), "fenced code stays in its section");
        // Not `.md`: one run of windows with the title.
        let c = chunks(Kind::Panel, "Board", Some("board.html"), body);
        assert_eq!(c.len(), 1);
        assert!(c[0].text.starts_with("Board\n\n# Release notes"));
        // A Shared Artifact is Markdown when it has headings.
        let c = chunks(Kind::SharedArtifact, "Doc", None, body);
        assert_eq!(c.len(), 3);
    }

    #[test]
    fn long_sections_are_windowed_and_chunks_are_capped() {
        let body = format!("## Big\n{}", words(1000));
        let c = chunks(Kind::Panel, "T", Some("a.md"), &body);
        assert!(c.len() > 2);
        assert!(c.iter().all(|c| c.text.starts_with("T › Big\n\n")));
        let huge = words(60_000);
        assert_eq!(chunks(Kind::AgentMessage, "", None, &huge).len(), MAX_CHUNKS);
        let many: String = (0..300).map(|i| format!("## H{i}\nsome text for section {i}\n")).collect();
        assert_eq!(chunks(Kind::Panel, "T", Some("a.md"), &many).len(), MAX_CHUNKS);
    }

    #[test]
    fn one_long_word_is_cut_hard() {
        let body = "x".repeat(4000);
        let c = chunks(Kind::AgentMessage, "", None, &body);
        covers(&body, &c);
        assert_eq!(c[0].end, WINDOW);
    }
}
