//! Stdio protocol: one JSON object per line. The contract is in the search v2 plan
//! ("Helper protocol"); `harness-core` is the only client.

use std::io::{self, BufRead, Write};

use serde::{Deserialize, Serialize};

/// What a text is. bge v1.5 embeds both the same way; other models may not.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Passage,
    Query,
}

#[derive(Debug, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    pub id: u64,
    pub kind: Kind,
    pub texts: Vec<String>,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(untagged)]
pub enum Line {
    Ready { ready: bool, dim: usize },
    Fatal { error: String },
    Vectors { id: u64, vectors: Vec<Vec<f32>> },
    Error { id: u64, error: String },
}

/// Turns texts into L2-normalized vectors, one per text, in order.
pub trait Embedder {
    fn dim(&self) -> usize;
    fn embed(&mut self, kind: Kind, texts: &[String]) -> anyhow::Result<Vec<Vec<f32>>>;
}

/// Parses one request line. On error, returns the id if the line had one (else 0).
pub fn parse_request(line: &str) -> Result<Request, (u64, String)> {
    serde_json::from_str::<Request>(line).map_err(|err| {
        let id = serde_json::from_str::<serde_json::Value>(line).ok().and_then(|v| v.get("id").and_then(serde_json::Value::as_u64)).unwrap_or(0);
        (id, format!("bad request: {err}"))
    })
}

fn handle<E: Embedder>(embedder: &mut E, line: &str) -> Line {
    let req = match parse_request(line) {
        Ok(req) => req,
        Err((id, error)) => return Line::Error { id, error },
    };
    match embedder.embed(req.kind, &req.texts) {
        Ok(vectors) if vectors.len() == req.texts.len() => Line::Vectors { id: req.id, vectors },
        Ok(vectors) => Line::Error { id: req.id, error: format!("embedder returned {} vectors for {} texts", vectors.len(), req.texts.len()) },
        Err(err) => Line::Error { id: req.id, error: format!("{err:#}") },
    }
}

pub fn write_line(out: &mut impl Write, line: &Line) -> io::Result<()> {
    serde_json::to_writer(&mut *out, line)?;
    out.write_all(b"\n")?;
    out.flush()
}

/// Loads the embedder, writes the ready (or error) line, then answers requests until EOF.
/// Returns the process exit code: 0 on EOF, 1 if loading failed.
pub fn serve<E: Embedder>(load: impl FnOnce() -> anyhow::Result<E>, input: impl BufRead, mut output: impl Write) -> io::Result<i32> {
    let mut embedder = match load() {
        Ok(e) => e,
        Err(err) => {
            write_line(&mut output, &Line::Fatal { error: format!("{err:#}") })?;
            return Ok(1);
        }
    };
    write_line(&mut output, &Line::Ready { ready: true, dim: embedder.dim() })?;
    for line in input.lines() {
        let line = line?;
        if line.trim().is_empty() {
            continue;
        }
        write_line(&mut output, &handle(&mut embedder, &line))?;
    }
    Ok(0)
}

/// Scales `v` to unit length in place. A zero vector stays zero.
pub fn l2_normalize(v: &mut [f32]) {
    let norm = v.iter().map(|x| x * x).sum::<f32>().sqrt();
    if norm > 0.0 {
        for x in v {
            *x /= norm;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Vector for a text: [len, 1], normalized. Fails on the text "boom".
    struct Fake;
    impl Embedder for Fake {
        fn dim(&self) -> usize {
            2
        }
        fn embed(&mut self, _kind: Kind, texts: &[String]) -> anyhow::Result<Vec<Vec<f32>>> {
            texts
                .iter()
                .map(|t| {
                    anyhow::ensure!(t != "boom", "cannot embed");
                    let mut v = vec![t.len() as f32, 1.0];
                    l2_normalize(&mut v);
                    Ok(v)
                })
                .collect()
        }
    }

    fn run(input: &str) -> (i32, Vec<serde_json::Value>) {
        let mut out = Vec::new();
        let code = serve(|| Ok(Fake), input.as_bytes(), &mut out).expect("io");
        let lines = String::from_utf8(out).expect("utf8").lines().map(|l| serde_json::from_str(l).expect("json line")).collect();
        (code, lines)
    }

    #[test]
    fn parses_requests() {
        let req = parse_request(r#"{"id":7,"kind":"query","texts":["a","b"]}"#).expect("ok");
        assert_eq!(req, Request { id: 7, kind: Kind::Query, texts: vec!["a".into(), "b".into()] });
        let req = parse_request(r#"{"id":1,"kind":"passage","texts":[]}"#).expect("ok");
        assert_eq!(req.kind, Kind::Passage);
    }

    #[test]
    fn parse_errors_keep_id_when_possible() {
        assert_eq!(parse_request(r#"{"id":5,"kind":"other","texts":[]}"#).unwrap_err().0, 5);
        assert_eq!(parse_request(r#"{"id":6,"kind":"query"}"#).unwrap_err().0, 6);
        assert_eq!(parse_request("not json").unwrap_err().0, 0);
        assert_eq!(parse_request(r#"{"id":-1,"kind":"query","texts":[]}"#).unwrap_err().0, 0);
        assert_eq!(parse_request(r#"{"id":"x"}"#).unwrap_err().0, 0);
    }

    #[test]
    fn ready_then_exit_zero_on_eof() {
        let (code, lines) = run("");
        assert_eq!(code, 0);
        assert_eq!(lines, vec![serde_json::json!({"ready": true, "dim": 2})]);
    }

    #[test]
    fn load_error_is_one_line_and_exit_one() {
        let mut out = Vec::new();
        let code = serve::<Fake>(|| anyhow::bail!("no model"), "".as_bytes(), &mut out).expect("io");
        assert_eq!(code, 1);
        assert_eq!(String::from_utf8(out).expect("utf8"), "{\"error\":\"no model\"}\n");
    }

    #[test]
    fn vectors_keep_text_order() {
        let (_, lines) = run("{\"id\":3,\"kind\":\"passage\",\"texts\":[\"abc\",\"\",\"a\"]}\n");
        assert_eq!(lines[1]["id"], 3);
        let vectors: Vec<Vec<f32>> = serde_json::from_value(lines[1]["vectors"].clone()).expect("vec");
        assert_eq!(vectors.len(), 3);
        // First component grows with text length: "abc" > "a" > "".
        assert!(vectors[0][0] > vectors[2][0] && vectors[2][0] > vectors[1][0]);
    }

    #[test]
    fn errors_keep_running() {
        let input = [
            "garbage",
            r#"{"id":2,"kind":"nope","texts":["a"]}"#,
            r#"{"id":3,"kind":"query","texts":["boom"]}"#,
            "",
            r#"{"id":4,"kind":"query","texts":["ok"]}"#,
        ]
        .join("\n");
        let (code, lines) = run(&input);
        assert_eq!(code, 0);
        assert_eq!(lines.len(), 5, "ready + 4 answers (blank line skipped)");
        assert_eq!(lines[1]["id"], 0);
        assert!(lines[1]["error"].is_string());
        assert_eq!(lines[2]["id"], 2);
        assert!(lines[2]["error"].is_string());
        assert_eq!(lines[3], serde_json::json!({"id": 3, "error": "cannot embed"}));
        assert_eq!(lines[4]["id"], 4);
        assert!(lines[4]["vectors"].is_array());
    }

    #[test]
    fn normalizes() {
        let mut v = vec![3.0, 4.0];
        l2_normalize(&mut v);
        assert_eq!(v, vec![0.6, 0.8]);
        let mut zero = vec![0.0, 0.0];
        l2_normalize(&mut zero);
        assert_eq!(zero, vec![0.0, 0.0]);
        let mut v = vec![1.0, -2.0, 0.5, 7.0];
        l2_normalize(&mut v);
        let norm: f32 = v.iter().map(|x| x * x).sum::<f32>().sqrt();
        assert!((norm - 1.0).abs() < 1e-6);
    }
}
