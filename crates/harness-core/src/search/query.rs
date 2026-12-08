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
/// Matches ranked and counted at most, the newest first (highest `ts_ms`): a word in most
/// documents would otherwise rank every one of them. Past it, `counts` are only a lower bound.
pub const COUNT_CAP: usize = 5000;
/// Default and largest `limit`.
pub const DEFAULT_LIMIT: u32 = 40;
pub const MAX_LIMIT: u32 = 200;

/// The words and `"quoted phrases"` of the user's query, with whether each was quoted: the one
/// split of the index query (`fts_query`) and the live scan (`live::needles`), so both look for
/// the same words. Control characters count as spaces; a word or phrase with no letter or digit
/// is dropped (the index has no token for it).
pub fn terms(input: &str) -> Vec<(String, bool)> {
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
    // FTS5 would refuse the empty phrase of a word with no token.
    terms.retain(|(t, _)| t.chars().any(char::is_alphanumeric));
    terms
}

/// The FTS5 query for the user's `input`, or `None` when no word is left (then only live hits).
///
/// Words (`terms`) are each quoted, so no FTS5 operator (`AND`, `NEAR`, `-`, `:`, `^`, `*`,
/// parentheses) works. `"quoted phrases"` stay phrases. The last word, when not quoted, at least
/// 2 characters long and not followed by a space, matches as a prefix. All words must match.
pub fn fts_query(input: &str) -> Option<String> {
    let trailing_space = input.ends_with(char::is_whitespace);
    let terms = terms(input);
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

/// The filters on `docs` (`d`) as SQL; their values are pushed to `params` (numbered after the
/// ones already there).
fn filter_sql(kinds: &[Kind], filters: &SearchFilters, params: &mut Vec<Box<dyn ToSql>>) -> String {
    // Kinds are fixed strings, never user input.
    let list: Vec<String> = kinds.iter().map(|k| format!("'{}'", k.as_str())).collect();
    let mut cond = format!("d.kind IN ({})", list.join(","));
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
    cond
}

/// Full-text candidates, best first (BM25 with the recency and folder boost), and the match
/// counts per kind.
fn fts_candidates(conn: &Connection, fts: &str, kinds: &[Kind], filters: &SearchFilters, now_ms: i64) -> rusqlite::Result<(Vec<Candidate>, Vec<SearchCount>)> {
    // The MATCH is `?1`.
    let mut params: Vec<Box<dyn ToSql>> = vec![Box::new(fts.to_owned())];
    let cond = filter_sql(kinds, filters, &mut params);
    let refs: Vec<&dyn ToSql> = params.iter().map(|p| p.as_ref()).collect();

    // Every match that passes the filters is ranked and counted, up to the `COUNT_CAP` newest of
    // them by `ts_ms` (not rowid: the start-up pass and a rebuild index the newest Sessions first,
    // and a changed document keeps its id). Snippets and highlights come last, only for the hits
    // kept (they read the text). BM25 only for the matches kept, in a second pass over the match
    // (`rowid + 0`: a filter, not one FTS5 lookup per id): ranking every match costs more than
    // finding the newest.
    const COLS: &str = "d.id, d.kind, d.session_id, d.thread_id, d.seq, d.path, d.ts_ms, d.folder";
    let count_cols: Vec<String> = kinds.iter().map(|k| format!("(SELECT count(*) FROM top WHERE kind = '{}')", k.as_str())).collect();
    let sql = format!(
        "WITH top AS MATERIALIZED (SELECT d.id, d.kind FROM docs_fts JOIN docs d ON d.id = docs_fts.rowid \
         WHERE docs_fts MATCH ?1 AND {cond} ORDER BY d.ts_ms DESC, d.id DESC LIMIT {COUNT_CAP}), \
         ranked AS MATERIALIZED (SELECT rowid AS id, bm25(docs_fts, 8.0, 1.0) AS r FROM docs_fts \
         WHERE docs_fts MATCH ?1 AND rowid + 0 IN (SELECT id FROM top) ORDER BY r LIMIT {CANDIDATES}) \
         SELECT {COLS}, ranked.r, {} FROM ranked JOIN docs d ON d.id = ranked.id ORDER BY ranked.r",
        count_cols.join(", ")
    );
    let (mut cands, kind_counts) = candidates(conn, &sql, &refs, kinds, filters, now_ms)?;
    cands.sort_by(|a, b| b.score.total_cmp(&a.score));
    let mut counts: Vec<SearchCount> = kinds
        .iter()
        .zip(kind_counts)
        .filter(|(_, n)| *n > 0)
        .map(|(k, n)| SearchCount { kind: k.search_kind(), count: u32::try_from(n).unwrap_or(u32::MAX) })
        .collect();
    counts.sort_by_key(|c| c.kind as u8);
    Ok((cands, counts))
}

/// Hits of each list merged in semantic mode: the full-text and the vector top `FUSED`.
pub const FUSED: usize = 50;
/// Reciprocal Rank Fusion constant: each list adds `1 / (RRF_K + rank)`, rank from 1.
pub const RRF_K: f64 = 60.0;
/// Bytes of a chunk read for a semantic hit's snippet, and the characters shown.
const SNIPPET_BYTES: usize = 800;
const SNIPPET_CHARS: usize = 160;

/// `kind, session_id, thread_id, seq, path, ts_ms` of a document row.
type DocRow = (String, Option<String>, Option<String>, Option<i64>, Option<String>, Option<i64>);

/// A document the vector search found: its best chunk (`body[start..end]`).
struct VectorHit {
    cand: Candidate,
    start: usize,
    end: usize,
}

/// The `n` documents whose best chunk is closest to `q` (dot product), best first, with the same
/// filters as the full-text search. Brute force over every chunk of `model`; chunks scoring
/// `min_score` or less are left out (`Embedder::min_similarity`).
fn vector_candidates(
    conn: &Connection,
    model: &str,
    q: &[f32],
    min_score: f32,
    kinds: &[Kind],
    filters: &SearchFilters,
    n: usize,
) -> rusqlite::Result<Vec<VectorHit>> {
    let kinds: Vec<Kind> = kinds.iter().copied().filter(|k| super::chunk::embeddable(*k)).collect();
    if kinds.is_empty() {
        return Ok(Vec::new());
    }
    let mut params: Vec<Box<dyn ToSql>> = vec![Box::new(model.to_owned())];
    let cond = filter_sql(&kinds, filters, &mut params);
    let refs: Vec<&dyn ToSql> = params.iter().map(|p| p.as_ref()).collect();
    let sql = format!("SELECT c.doc_id, c.start, c.\"end\", c.vec FROM chunks c JOIN docs d ON d.id = c.doc_id WHERE c.model = ?1 AND {cond}");
    let mut stmt = conn.prepare_cached(&sql)?;
    // Best chunk per document: (score, start, end).
    let mut best: HashMap<i64, (f32, usize, usize)> = HashMap::new();
    let mut rows = stmt.query(refs.as_slice())?;
    while let Some(r) = rows.next()? {
        let blob = r.get_ref(3)?.as_blob().unwrap_or_default();
        let Some(score) = super::embed::dot_blob(blob, q) else { continue };
        if score <= min_score {
            continue;
        }
        let doc: i64 = r.get(0)?;
        if best.get(&doc).is_none_or(|(s, _, _)| score > *s) {
            let (start, end): (i64, i64) = (r.get(1)?, r.get(2)?);
            best.insert(doc, (score, start.max(0) as usize, end.max(0) as usize));
        }
    }
    let mut top: Vec<(i64, (f32, usize, usize))> = best.into_iter().collect();
    top.sort_by(|a, b| b.1.0.total_cmp(&a.1.0).then(b.0.cmp(&a.0)));
    top.truncate(n);
    let mut doc = conn.prepare_cached("SELECT d.kind, d.session_id, d.thread_id, d.seq, d.path, d.ts_ms FROM docs d WHERE d.id = ?1")?;
    let mut out = Vec::with_capacity(top.len());
    for (id, (score, start, end)) in top {
        let (kind, session_id, thread_id, seq, path, ts_ms): DocRow =
            doc.query_row([id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)))?;
        let Some(kind) = Kind::parse(&kind) else { continue };
        let cand = Candidate { id, kind, session_id, thread_id, seq, path, ts_ms: ts_ms.unwrap_or(0), score: f64::from(score) };
        out.push(VectorHit { cand, start, end });
    }
    Ok(out)
}

/// Reciprocal Rank Fusion of ranked id lists: each list adds `1 / (RRF_K + rank)` (rank from 1) to
/// an id's score. Best first; equal scores keep the order ids were first seen in.
pub fn rrf(lists: &[&[i64]]) -> Vec<(i64, f64)> {
    let mut out: Vec<(i64, f64)> = Vec::new();
    let mut at: HashMap<i64, usize> = HashMap::new();
    for list in lists {
        for (i, id) in list.iter().enumerate() {
            let add = 1.0 / (RRF_K + (i + 1) as f64);
            match at.get(id) {
                Some(&j) => out[j].1 += add,
                None => {
                    at.insert(*id, out.len());
                    out.push((*id, add));
                }
            }
        }
    }
    out.sort_by(|a, b| b.1.total_cmp(&a.1));
    out
}

/// The words of the query (`terms`, phrases split into words), lowercased, for literal
/// highlights in semantic hits (2 or more characters).
fn query_words(text: &str) -> Vec<Vec<char>> {
    terms(text)
        .iter()
        .flat_map(|(t, _)| t.split_whitespace())
        .map(|w| w.chars().flat_map(char::to_lowercase).collect::<Vec<char>>())
        .filter(|w| w.len() >= 2 && w.iter().any(|c| c.is_alphanumeric()))
        .collect()
}

/// Where `words` occur in `text` (any case), merged, in UTF-16 code units.
pub fn literal_ranges(text: &str, words: &[Vec<char>]) -> Vec<[u32; 2]> {
    let chars: Vec<char> = text.chars().collect();
    // One lowercase char per char, so positions stay aligned.
    let lower: Vec<char> = chars.iter().map(|c| c.to_lowercase().next().unwrap_or(*c)).collect();
    let mut utf16 = Vec::with_capacity(chars.len() + 1);
    let mut pos = 0u32;
    for c in &chars {
        utf16.push(pos);
        pos += c.len_utf16() as u32;
    }
    utf16.push(pos);
    let mut found: Vec<[usize; 2]> = Vec::new();
    for w in words {
        if w.len() > lower.len() {
            continue;
        }
        for i in 0..=lower.len() - w.len() {
            if lower[i..i + w.len()] == w[..] {
                found.push([i, i + w.len()]);
            }
        }
    }
    found.sort_unstable();
    let mut merged: Vec<[usize; 2]> = Vec::new();
    for r in found {
        match merged.last_mut() {
            Some(last) if r[0] <= last[1] => last[1] = last[1].max(r[1]),
            _ => merged.push(r),
        }
    }
    merged.into_iter().map(|[a, b]| [utf16[a], utf16[b]]).collect()
}

/// A semantic hit's snippet: the start of its chunk, whitespace folded, about `SNIPPET_CHARS`
/// characters cut at a word, `…` when cut. The chunk's offsets may be stale (the body changed
/// after it was embedded, before it is embedded again): a range past the body's end shows the
/// body's start, and a start inside a char moves to the next char.
fn chunk_snippet(conn: &Connection, id: i64, start: usize, end: usize) -> rusqlite::Result<String> {
    let body_len: Option<i64> = conn.prepare_cached("SELECT length(CAST(body AS BLOB)) FROM docs WHERE id = ?1")?.query_row([id], |r| r.get(0))?;
    let body_len = usize::try_from(body_len.unwrap_or(0)).unwrap_or(0);
    let (start, end) = if start < end && start < body_len { (start, end.min(body_len)) } else { (0, body_len) };
    let len = end.saturating_sub(start).min(SNIPPET_BYTES);
    let bytes: Vec<u8> = conn
        .prepare_cached("SELECT substr(CAST(body AS BLOB), ?2, ?3) FROM docs WHERE id = ?1")?
        .query_row(rusqlite::params![id, start as i64 + 1, len as i64], |r| r.get::<_, Option<Vec<u8>>>(0))?
        .unwrap_or_default();
    // A start inside a char: skip its continuation bytes (0b10xx_xxxx).
    let skip = bytes.iter().take_while(|b| *b & 0xC0 == 0x80).count();
    let bytes = &bytes[skip..];
    // The range ends at a char boundary, the byte cap may not: keep the valid start.
    let text = match std::str::from_utf8(bytes) {
        Ok(s) => s,
        Err(e) => std::str::from_utf8(&bytes[..e.valid_up_to()]).unwrap_or_default(),
    };
    let folded = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if folded.chars().count() <= SNIPPET_CHARS && len == end.saturating_sub(start) {
        return Ok(folded);
    }
    let cut = folded.char_indices().nth(SNIPPET_CHARS).map_or(folded.len(), |(i, _)| i);
    let at_word = folded[..cut].rfind(' ').filter(|i| *i > cut / 2).unwrap_or(cut);
    Ok(format!("{}…", folded[..at_word].trim_end()))
}

/// A ranked document and, for one only the vector search found, its best chunk.
type Ranked = (Candidate, Option<(usize, usize)>);

/// Runs the query on the index: full text (`fts`), and in semantic mode (`vector`: the model id
/// and the query's vector) the vector search too, merged by RRF.
/// `vector`: model id, query vector, and the score a chunk must beat (`Embedder::min_similarity`). Without `vector` the hits are
/// those of full text alone. `now_ms` drives the recency boost. Counts are full text only.
#[allow(clippy::too_many_arguments, reason = "one query's inputs")]
pub fn run(
    conn: &Connection,
    text: &str,
    fts: Option<&str>,
    vector: Option<(&str, &[f32], f32)>,
    kinds: &[Kind],
    filters: &SearchFilters,
    limit: u32,
    now_ms: i64,
) -> rusqlite::Result<(Vec<SearchHit>, Vec<SearchCount>)> {
    if kinds.is_empty() {
        return Ok((Vec::new(), Vec::new()));
    }
    let (fts_cands, counts) = match fts {
        Some(f) => fts_candidates(conn, f, kinds, filters, now_ms)?,
        None => (Vec::new(), Vec::new()),
    };
    let ranked: Vec<Ranked> = match vector {
        None => fts_cands.into_iter().map(|c| (c, None)).collect(),
        Some((model, q, min_score)) => {
            let vec_hits = vector_candidates(conn, model, q, min_score, kinds, filters, FUSED)?;
            let fts_ids: Vec<i64> = fts_cands.iter().take(FUSED).map(|c| c.id).collect();
            let vec_ids: Vec<i64> = vec_hits.iter().map(|h| h.cand.id).collect();
            let fused = rrf(&[&fts_ids, &vec_ids]);
            let mut fts_by: HashMap<i64, Candidate> = fts_cands.into_iter().map(|c| (c.id, c)).collect();
            let mut vec_by: HashMap<i64, VectorHit> = vec_hits.into_iter().map(|h| (h.cand.id, h)).collect();
            let mut out: Vec<Ranked> = Vec::with_capacity(fused.len() + fts_by.len());
            for (id, _) in &fused {
                // Found by full text too: a full-text hit (its marks and match).
                if let Some(c) = fts_by.remove(id) {
                    out.push((c, None));
                } else if let Some(h) = vec_by.remove(id) {
                    out.push((h.cand, Some((h.start, h.end))));
                }
            }
            // Full-text candidates past the fused top, in their order.
            let mut rest: Vec<Candidate> = fts_by.into_values().collect();
            rest.sort_by(|a, b| b.score.total_cmp(&a.score));
            out.extend(rest.into_iter().map(|c| (c, None)));
            out
        }
    };
    let hits = finish(conn, text, fts, ranked, filters, limit)?;
    Ok((hits, counts))
}

/// Ranked documents to hits: one per Session and kind (unless one Session is asked for), cut to
/// `limit`, with titles, snippets and highlight ranges.
fn finish(conn: &Connection, text: &str, fts: Option<&str>, ranked: Vec<Ranked>, filters: &SearchFilters, limit: u32) -> rusqlite::Result<Vec<SearchHit>> {
    // One hit per Session and kind, unless one Session is asked for.
    let collapse = filters.session_id.is_none();
    let mut groups: HashMap<(String, Kind), usize> = HashMap::new();
    let mut picked: Vec<(Ranked, u32)> = Vec::new();
    for r in ranked {
        let key = r.0.session_id.clone().filter(|_| collapse).map(|s| (s, r.0.kind));
        if let Some(key) = key {
            if let Some(&i) = groups.get(&key) {
                picked[i].1 += 1;
                continue;
            }
            groups.insert(key, picked.len());
        }
        picked.push((r, 0));
    }
    picked.truncate(limit.clamp(1, MAX_LIMIT) as usize);

    // Message hits carry their Session's title.
    let mut titles: HashMap<String, String> = HashMap::new();
    let mut title_stmt = conn.prepare_cached("SELECT title FROM docs WHERE key = ?1")?;
    let mut doc_title = conn.prepare_cached("SELECT title FROM docs WHERE id = ?1")?;
    let marked = match fts {
        Some(f) => marks(conn, f, picked.iter().filter(|((_, v), _)| v.is_none()).map(|((c, _), _)| c.id)).unwrap_or_default(),
        None => HashMap::new(),
    };
    let words = query_words(text);
    let mut hits = Vec::with_capacity(picked.len());
    for ((c, semantic), more) in picked {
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
                (title, Vec::new(), if semantic.is_some() { SearchMatch::Semantic } else { SearchMatch::Body })
            }
            _ if semantic.is_some() => {
                let title: String = doc_title.query_row([c.id], |r| r.get(0)).unwrap_or_default();
                let r = literal_ranges(&title, &words);
                (title, r, SearchMatch::Semantic)
            }
            _ => {
                let (title, r) = ranges(marked_title);
                let m = if r.is_empty() { SearchMatch::Body } else { SearchMatch::Title };
                (title, r, m)
            }
        };
        let (snippet, snippet_ranges) = match semantic {
            Some((start, end)) => {
                let s = chunk_snippet(conn, c.id, start, end).unwrap_or_default();
                let r = literal_ranges(&s, &words);
                (s, r)
            }
            None => ranges(marked_snippet),
        };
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
    Ok(hits)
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

    #[test]
    fn rrf_adds_one_over_k_plus_rank_per_list() {
        // a: 1/61 + 1/63; b: 1/62; c: 1/63 + 1/61; d: 1/62.
        let fused = rrf(&[&[1, 2, 3], &[3, 4, 1]]);
        let ids: Vec<i64> = fused.iter().map(|(id, _)| *id).collect();
        assert_eq!(ids, [1, 3, 2, 4], "equal scores keep the order first seen");
        assert!((fused[0].1 - (1.0 / 61.0 + 1.0 / 63.0)).abs() < 1e-12);
        assert!((fused[2].1 - 1.0 / 62.0).abs() < 1e-12);
        // In both lists, even low, beats the top of one list.
        let fused = rrf(&[&[1, 2], &[3, 2]]);
        assert_eq!(fused[0].0, 2);
    }

    #[test]
    fn chunk_snippets_survive_stale_offsets() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE docs(id INTEGER PRIMARY KEY, body TEXT NOT NULL)").unwrap();
        conn.execute("INSERT INTO docs(id, body) VALUES (1, 'über die Brücke gehen')", []).unwrap();
        // In range.
        assert_eq!(chunk_snippet(&conn, 1, 0, 5).unwrap(), "über");
        // Past the end (the body got shorter): the body's start.
        assert_eq!(chunk_snippet(&conn, 1, 400, 900).unwrap(), "über die Brücke gehen");
        // The end past the body's end: cut at the end.
        assert_eq!(chunk_snippet(&conn, 1, 6, 900).unwrap(), "die Brücke gehen");
        // A start inside `ü` (2 bytes): from the next char.
        assert_eq!(chunk_snippet(&conn, 1, 1, 5).unwrap(), "ber");
        // An empty or reversed range: the body's start.
        assert_eq!(chunk_snippet(&conn, 1, 5, 5).unwrap(), "über die Brücke gehen");
    }

    #[test]
    fn the_cap_keeps_the_newest_matches_by_time_not_by_rowid() {
        use super::super::index::{self, Doc};
        let dir = tempfile::tempdir().unwrap();
        let mut conn = index::open(dir.path()).unwrap();
        let tx = conn.transaction().unwrap();
        // The newest are indexed first (lowest rowids), like the newest Session in the start-up
        // pass. They say the word twice, so once kept they rank first on merit, whatever order
        // the ties among the older ones take.
        let newest = (0..20).map(|i| ("newest", i, 2_000_000, "the made-up dev server binds to a port, the port is free"));
        let older = (0..COUNT_CAP as u64).map(|i| ("older", i, 1_000_000, "the made-up dev server binds to a free port"));
        for (session, seq, ts_ms, body) in newest.chain(older) {
            let key = index::message_key(session, seq);
            let doc = Doc {
                key: &key,
                kind: Kind::AgentMessage,
                session_id: Some(session),
                thread_id: None,
                seq: Some(seq),
                path: None,
                ts_ms,
                folder: None,
                archived: false,
                title: "",
                body,
            };
            index::upsert(&tx, &doc).unwrap();
        }
        index::commit(tx).unwrap();
        let (cands, _) = fts_candidates(&conn, "\"port\"", &[Kind::AgentMessage], &SearchFilters::default(), 2_000_000).unwrap();
        let newest: Vec<bool> = cands.iter().map(|c| c.session_id.as_deref() == Some("newest")).collect();
        assert_eq!(newest.iter().filter(|n| **n).count(), 20, "the newest matches were cut");
        assert!(newest[..20].iter().all(|n| *n), "the newest matches rank first");
    }

    #[test]
    fn literal_ranges_are_case_blind_merged_utf16() {
        let words = query_words("Port \"über\" a");
        assert_eq!(literal_ranges("😀 PORT Über reports", &words), [[3, 7], [8, 12], [15, 19]]);
    }
}
