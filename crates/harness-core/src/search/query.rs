//! Search queries: the user's text to an FTS5 query (never FTS5 syntax from the user), the SQL,
//! the rerank, the collapse per Session and the highlight ranges.

use std::collections::HashMap;

use rusqlite::{Connection, ToSql};

use super::extract::Kind;
use crate::api::{SearchCount, SearchFilters, SearchHit, SearchMatch, SearchScope};

/// Hit markers `snippet()` and `highlight()` put around matched text.
const OPEN: char = '\u{1}';
const CLOSE: char = '\u{2}';
/// Candidates read before the rerank and collapse.
const CANDIDATES: usize = 300;
/// Matches ranked and counted at most, the newest first (highest rowid): a word in most documents
/// would otherwise rank every one of them. Past it, `counts` are only a lower bound.
pub const COUNT_CAP: usize = 5000;
/// Default and largest `limit`.
pub const DEFAULT_LIMIT: u32 = 40;
pub const MAX_LIMIT: u32 = 200;

/// The FTS5 query for the user's `input`, or `None` when no word is left (then only live hits).
///
/// Words are split on whitespace and each one is quoted, so no FTS5 operator (`AND`, `NEAR`,
/// `-`, `:`, `^`, `*`, parentheses) works. `"quoted phrases"` stay phrases. The last word, when
/// not quoted, at least 2 characters long and not followed by a space, matches as a prefix. All
/// words must match.
pub fn fts_query(input: &str) -> Option<String> {
    let trailing_space = input.ends_with(char::is_whitespace);
    let input: String = input.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    let mut terms: Vec<(String, bool)> = Vec::new();
    let mut rest = input.as_str();
    loop {
        rest = rest.trim_start();
        if rest.is_empty() {
            break;
        }
        if let Some(after) = rest.strip_prefix('"') {
            let end = after.find('"').unwrap_or(after.len());
            terms.push((after[..end].to_owned(), true));
            rest = after.get(end + 1..).unwrap_or("");
        } else {
            let end = rest.find(|c: char| c.is_whitespace() || c == '"').unwrap_or(rest.len());
            terms.push((rest[..end].to_owned(), false));
            rest = &rest[end..];
        }
    }
    // A word with no letter or digit has no token: FTS5 would refuse the empty phrase.
    terms.retain(|(t, _)| t.chars().any(char::is_alphanumeric));
    let n = terms.len();
    let parts: Vec<String> = terms
        .into_iter()
        .enumerate()
        .map(|(i, (t, quoted))| {
            let q = format!("\"{}\"", t.replace('"', "\"\""));
            let prefix = i + 1 == n && !quoted && !trailing_space && t.chars().count() >= 2;
            if prefix { format!("{q}*") } else { q }
        })
        .collect();
    (!parts.is_empty()).then(|| parts.join(" "))
}

/// The document kinds the scopes cover; empty scopes: all.
pub fn kinds(scopes: &[SearchScope]) -> Vec<Kind> {
    if scopes.is_empty() {
        return Kind::ALL.to_vec();
    }
    let mut out = Vec::new();
    for s in scopes {
        match s {
            SearchScope::Sessions => out.push(Kind::Session),
            SearchScope::Messages => out.extend([Kind::UserMessage, Kind::AgentMessage]),
            SearchScope::Panels => out.push(Kind::Panel),
            SearchScope::SharedArtifacts => out.push(Kind::SharedArtifact),
            SearchScope::Tasks => out.push(Kind::Task),
            SearchScope::Live => {}
        }
    }
    out
}

/// Text with markers to the text without them and the marked ranges, in UTF-16 code units.
pub fn ranges(marked: &str) -> (String, Vec<[u32; 2]>) {
    let mut text = String::with_capacity(marked.len());
    let mut out = Vec::new();
    let (mut pos, mut start) = (0u32, None);
    for c in marked.chars() {
        match c {
            OPEN => start = Some(pos),
            CLOSE => {
                if let Some(s) = start.take()
                    && pos > s
                {
                    out.push([s, pos]);
                }
            }
            c => {
                text.push(c);
                pos += c.len_utf16() as u32;
            }
        }
    }
    (text, out)
}

struct Candidate {
    id: i64,
    kind: Kind,
    session_id: Option<String>,
    thread_id: Option<String>,
    seq: Option<i64>,
    path: Option<String>,
    ts_ms: i64,
    score: f64,
}

/// Rows of the candidate query (`COLS`, the rank, then one match count per kind of `kinds`) with
/// the rerank score, and the counts.
fn candidates(
    conn: &Connection,
    sql: &str,
    params: &[&dyn ToSql],
    kinds: &[Kind],
    filters: &SearchFilters,
    now_ms: i64,
) -> rusqlite::Result<(Vec<Candidate>, Vec<i64>)> {
    let mut stmt = conn.prepare_cached(sql)?;
    let mut counts = vec![0; kinds.len()];
    let mut out = Vec::new();
    let mut rows = stmt.query(params)?;
    while let Some(r) = rows.next()? {
        if out.is_empty() {
            for (i, n) in counts.iter_mut().enumerate() {
                *n = r.get(9 + i)?;
            }
        }
        let kind: String = r.get(1)?;
        let rank: f64 = r.get(8)?;
        let ts_ms: i64 = r.get::<_, Option<i64>>(6)?.unwrap_or(0);
        let folder: Option<String> = r.get(7)?;
        let age_days = ((now_ms - ts_ms).max(0) as f64) / 86_400_000.0;
        let mut score = -rank * (1.0 + 0.5 / (1.0 + age_days / 7.0));
        if folder.is_some() && folder == filters.current_folder {
            score *= 1.1;
        }
        let Some(kind) = Kind::parse(&kind) else { continue };
        out.push(Candidate { id: r.get(0)?, kind, session_id: r.get(2)?, thread_id: r.get(3)?, seq: r.get(4)?, path: r.get(5)?, ts_ms, score });
    }
    Ok((out, counts))
}

/// Marked title and snippet of each of `ids`, in one pass over the matches: a prefix with no
/// prefix index (4 or more characters) is looked up once, not once per hit.
fn marks(conn: &Connection, fts: &str, ids: impl Iterator<Item = i64>) -> rusqlite::Result<HashMap<i64, (String, String)>> {
    let ids: Vec<i64> = ids.collect();
    let (Some(min), Some(max)) = (ids.iter().min(), ids.iter().max()) else { return Ok(HashMap::new()) };
    let list: Vec<String> = ids.iter().map(i64::to_string).collect();
    // `rowid + 0`: a filter on the rows, not one FTS5 lookup per id. The range limits the scan.
    let sql = format!(
        "SELECT rowid, highlight(docs_fts, 0, char(1), char(2)), snippet(docs_fts, 1, char(1), char(2), '…', 16) FROM docs_fts \
         WHERE docs_fts MATCH ?1 AND rowid BETWEEN {min} AND {max} AND rowid + 0 IN ({})",
        list.join(",")
    );
    let mut stmt = conn.prepare(&sql)?;
    stmt.query_map([fts], |r| {
        Ok((r.get::<_, i64>(0)?, (r.get::<_, Option<String>>(1)?.unwrap_or_default(), r.get::<_, Option<String>>(2)?.unwrap_or_default())))
    })?
    .collect()
}

/// Runs the query on the index. `now_ms` drives the recency boost.
pub fn run(
    conn: &Connection,
    fts: &str,
    kinds: &[Kind],
    filters: &SearchFilters,
    limit: u32,
    now_ms: i64,
) -> rusqlite::Result<(Vec<SearchHit>, Vec<SearchCount>)> {
    if kinds.is_empty() {
        return Ok((Vec::new(), Vec::new()));
    }
    // Filters on `docs` (`d`); the MATCH is `?1`.
    let mut cond = String::from("1");
    let mut params: Vec<Box<dyn ToSql>> = vec![Box::new(fts.to_owned())];
    // Kinds are fixed strings, never user input.
    let list: Vec<String> = kinds.iter().map(|k| format!("'{}'", k.as_str())).collect();
    cond.push_str(&format!(" AND d.kind IN ({})", list.join(",")));
    if let Some(s) = &filters.session_id {
        params.push(Box::new(s.clone()));
        cond.push_str(&format!(" AND d.session_id = ?{}", params.len()));
    }
    if let Some(f) = &filters.folder {
        params.push(Box::new(f.clone()));
        cond.push_str(&format!(" AND d.folder = ?{}", params.len()));
    }
    if !filters.include_archived {
        cond.push_str(" AND d.archived = 0");
    }
    let refs: Vec<&dyn ToSql> = params.iter().map(|p| p.as_ref()).collect();

    // Every match that passes the filters is ranked and counted, up to the `COUNT_CAP` newest of
    // them (rowid order is index order, which follows the logs). Snippets and highlights come
    // last, only for the hits kept (they read the text).
    const COLS: &str = "d.id, d.kind, d.session_id, d.thread_id, d.seq, d.path, d.ts_ms, d.folder";
    let count_cols: Vec<String> = kinds.iter().map(|k| format!("sum(kind = '{}') OVER ()", k.as_str())).collect();
    let sql = format!(
        "SELECT *, {} FROM (SELECT {COLS}, bm25(docs_fts, 8.0, 1.0) AS r FROM docs_fts JOIN docs d ON d.id = docs_fts.rowid \
         WHERE docs_fts MATCH ?1 AND {cond} ORDER BY docs_fts.rowid DESC LIMIT {COUNT_CAP}) ORDER BY r LIMIT {CANDIDATES}",
        count_cols.join(", ")
    );
    let (mut cands, kind_counts) = candidates(conn, &sql, &refs, kinds, filters, now_ms)?;
    cands.sort_by(|a, b| b.score.total_cmp(&a.score));

    // One hit per Session and kind, unless one Session is asked for.
    let collapse = filters.session_id.is_none();
    let mut groups: HashMap<(String, Kind), usize> = HashMap::new();
    let mut picked: Vec<(Candidate, u32)> = Vec::new();
    for c in cands {
        let key = c.session_id.clone().filter(|_| collapse).map(|s| (s, c.kind));
        if let Some(key) = key {
            if let Some(&i) = groups.get(&key) {
                picked[i].1 += 1;
                continue;
            }
            groups.insert(key, picked.len());
        }
        picked.push((c, 0));
    }
    picked.truncate(limit.clamp(1, MAX_LIMIT) as usize);

    // Message hits carry their Session's title.
    let mut titles: HashMap<String, String> = HashMap::new();
    let mut title_stmt = conn.prepare_cached("SELECT title FROM docs WHERE key = ?1")?;
    let marked = marks(conn, fts, picked.iter().map(|(c, _)| c.id)).unwrap_or_default();
    let mut hits = Vec::with_capacity(picked.len());
    for (c, more) in picked {
        let (marked_title, marked_snippet) = marked.get(&c.id).map(|(t, s)| (t.as_str(), s.as_str())).unwrap_or_default();
        let (title, title_ranges, matched) = match c.kind {
            Kind::UserMessage | Kind::AgentMessage => {
                let sid = c.session_id.clone().unwrap_or_default();
                let title = match titles.get(&sid) {
                    Some(t) => t.clone(),
                    None => {
                        let t: String = title_stmt.query_row([super::index::session_key(&sid)], |r| r.get(0)).unwrap_or_default();
                        titles.insert(sid, t.clone());
                        t
                    }
                };
                (title, Vec::new(), SearchMatch::Body)
            }
            _ => {
                let (title, r) = ranges(marked_title);
                let m = if r.is_empty() { SearchMatch::Body } else { SearchMatch::Title };
                (title, r, m)
            }
        };
        let (snippet, snippet_ranges) = ranges(marked_snippet);
        hits.push(SearchHit {
            kind: c.kind.search_kind(),
            session_id: c.session_id,
            thread_id: c.thread_id,
            seq: c.seq.and_then(|s| u64::try_from(s).ok()),
            path: c.path,
            live: None,
            title,
            snippet,
            title_ranges,
            snippet_ranges,
            ts_ms: c.ts_ms,
            r#match: matched,
            more_in_session: more,
        });
    }

    let mut counts: Vec<SearchCount> = kinds
        .iter()
        .zip(kind_counts)
        .filter(|(_, n)| *n > 0)
        .map(|(k, n)| SearchCount { kind: k.search_kind(), count: u32::try_from(n).unwrap_or(u32::MAX) })
        .collect();
    counts.sort_by_key(|c| c.kind as u8);
    Ok((hits, counts))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn words_are_quoted_and_the_last_one_is_a_prefix() {
        assert_eq!(fts_query("app port").as_deref(), Some(r#""app" "port"*"#));
        assert_eq!(fts_query("app port ").as_deref(), Some(r#""app" "port""#));
        // One character: no prefix (it would match half the index).
        assert_eq!(fts_query("port a").as_deref(), Some(r#""port" "a""#));
    }

    #[test]
    fn fts_operators_are_plain_text() {
        assert_eq!(fts_query("a NEAR b").as_deref(), Some(r#""a" "NEAR" "b""#));
        assert_eq!(fts_query("-port").as_deref(), Some(r#""-port"*"#));
        assert_eq!(fts_query("title:port").as_deref(), Some(r#""title:port"*"#));
        assert_eq!(fts_query("^port* OR x").as_deref(), Some(r#""^port*" "OR" "x""#));
        assert_eq!(fts_query("(a AND b)").as_deref(), Some(r#""(a" "AND" "b)"*"#));
        assert_eq!(fts_query("it's").as_deref(), Some(r#""it's"*"#));
    }

    #[test]
    fn quotes_make_phrases_and_inner_quotes_are_doubled() {
        assert_eq!(fts_query(r#""port mapping" app"#).as_deref(), Some(r#""port mapping" "app"*"#));
        assert_eq!(fts_query(r#"say "hi"#).as_deref(), Some(r#""say" "hi""#));
        assert_eq!(fts_query(r#"a"b"#).as_deref(), Some(r#""a" "b""#));
        assert_eq!(fts_query("ab\u{0}cd\u{7}").as_deref(), Some(r#""ab" "cd"*"#));
    }

    #[test]
    fn nothing_left_is_none() {
        assert_eq!(fts_query(""), None);
        assert_eq!(fts_query("   "), None);
        assert_eq!(fts_query(r#"- * "" ""#), None);
    }

    #[test]
    fn markers_become_utf16_ranges() {
        let (text, r) = ranges("😀 the \u{1}port\u{2} and \u{1}é\u{2}");
        assert_eq!(text, "😀 the port and é");
        // The emoji is 2 UTF-16 code units.
        assert_eq!(r, [[7, 11], [16, 17]]);
        let utf16: Vec<u16> = text.encode_utf16().collect();
        assert_eq!(String::from_utf16(&utf16[7..11]).unwrap(), "port");
    }

    #[test]
    fn every_built_query_is_valid_fts5() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE VIRTUAL TABLE t USING fts5(title, body, tokenize=\"unicode61 remove_diacritics 2\", prefix='3'); INSERT INTO t VALUES ('Port map', 'binds to port 8787 append_unless');").unwrap();
        for input in [
            "port",
            "a NEAR b",
            "-port",
            "title:port",
            "^port*",
            "(a AND b)",
            r#""port mapping"#,
            r#"say "hi"#,
            "append_unless",
            "\"append_unless\"",
            "x:y:z",
            "NOT",
            "{a}",
            "a+b",
            "Ünïcödé",
            "a'b c",
        ] {
            let q = fts_query(input).unwrap();
            let r: rusqlite::Result<i64> = conn.query_row("SELECT count(*) FROM t WHERE t MATCH ?1", [&q], |r| r.get(0));
            assert!(r.is_ok(), "{input:?} -> {q:?}: {r:?}");
        }
        let n: i64 = conn.query_row("SELECT count(*) FROM t WHERE t MATCH ?1", [fts_query("append_unless").unwrap()], |r| r.get(0)).unwrap();
        assert_eq!(n, 1);
    }
}
