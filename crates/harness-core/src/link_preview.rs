//! Link previews (`FrontendLinkPreview`, ADR 0036): what a web page says about itself, for a link
//! card. Reads only the start of the page (`PAGE_BYTES`) and takes the Open Graph tags from its
//! `<head>`, else its `<title>`, meta description and icon. Results are kept in memory for an hour;
//! a Frontend keeps its own copy (the canvas: in the link element), so a card shows offline. Page
//! and image reach public hosts only (`Opts::public_only`): never this machine or the local network.

use std::collections::HashMap;
use std::sync::LazyLock;
use std::time::{Duration, Instant};

use reqwest::Url;

use crate::api::LinkPreview;
use crate::http::{self, Opts};

/// How much of a page is read: the `<head>` is near the start.
const PAGE_BYTES: usize = 512 * 1024;
/// Largest preview image that is stored.
const MAX_IMAGE: u64 = 5 * 1024 * 1024;
const CACHE_TTL: Duration = Duration::from_secs(60 * 60);
const CACHE_MAX: usize = 256;
/// Longest title, site name and description kept, in characters.
const MAX_TITLE: usize = 300;
const MAX_DESCRIPTION: usize = 600;

static CACHE: LazyLock<parking_lot::Mutex<HashMap<String, (Instant, LinkPreview)>>> = LazyLock::new(Default::default);

/// The https URL to fetch for `url`: an `http://` URL is tried as `https://` (the core fetches https
/// only). Refuses other schemes.
fn fetch_url(url: &str) -> anyhow::Result<Url> {
    let mut u = Url::parse(url.trim()).map_err(|e| crate::error::invalid(format!("{url} is not a URL ({e})")))?;
    match u.scheme() {
        "https" => {}
        "http" => u.set_scheme("https").map_err(|()| crate::error::invalid(format!("{url} has no https form")))?,
        s => return Err(crate::error::invalid(format!("{s} links have no preview"))),
    }
    Ok(u)
}

/// The preview of `url` (from the cache unless `fresh`).
pub async fn preview(url: &str, fresh: bool) -> anyhow::Result<LinkPreview> {
    let key = url.trim().to_owned();
    if !fresh {
        let cache = CACHE.lock();
        if let Some((at, p)) = cache.get(&key).filter(|(at, _)| at.elapsed() < CACHE_TTL) {
            tracing::trace!(?at, "link preview from cache");
            return Ok(p.clone());
        }
    }
    let target = fetch_url(&key)?;
    let o = Opts::small().public_only().accept("text/html,application/xhtml+xml;q=0.9,*/*;q=0.5");
    let head =
        http::get_head(target.as_str(), &o, PAGE_BYTES, is_html).await.map_err(|e| crate::error::from_http(&e, format!("could not read {target}: {e}")))?;
    let page = Url::parse(&head.url).unwrap_or(target);
    let p = if is_html(&head.content_type) {
        parse_head(&String::from_utf8_lossy(&head.body), &page)
    } else if head.content_type.starts_with("image/") {
        LinkPreview { url: page.to_string(), image: Some(page.to_string()), favicon: default_icon(&page), ..Default::default() }
    } else {
        LinkPreview { url: page.to_string(), favicon: default_icon(&page), ..Default::default() }
    };
    let mut cache = CACHE.lock();
    if cache.len() >= CACHE_MAX {
        cache.retain(|_, (at, _)| at.elapsed() < CACHE_TTL);
        if cache.len() >= CACHE_MAX {
            cache.clear();
        }
    }
    cache.insert(key, (Instant::now(), p.clone()));
    Ok(p)
}

fn is_html(content_type: &str) -> bool {
    // No type at all: worth a look.
    content_type.is_empty() || content_type == "text/html" || content_type == "application/xhtml+xml"
}

/// A preview image's bytes: a name for it, its type (PNG, JPEG, GIF or WebP, by its first bytes) and
/// the bytes. Refuses anything else and images over 5 MB.
pub async fn fetch_image(url: &str) -> anyhow::Result<(String, &'static str, Vec<u8>)> {
    let u = fetch_url(url)?;
    let o = Opts { max_bytes: MAX_IMAGE, ..Opts::small() }.public_only().accept("image/png,image/jpeg,image/gif,image/webp,image/*;q=0.8");
    let bytes = http::get_bytes(u.as_str(), &o).await.map_err(|e| crate::error::from_http(&e, format!("could not read {u}: {e}")))?;
    let mime = sniff_image(&bytes).ok_or_else(|| crate::error::invalid(format!("{u} is not a PNG, JPEG, GIF or WebP image")))?;
    let name = u.path_segments().and_then(|mut s| s.next_back()).filter(|n| !n.is_empty()).unwrap_or("link-preview").to_owned();
    Ok((name, mime, bytes))
}

fn sniff_image(b: &[u8]) -> Option<&'static str> {
    if b.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else if b.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some("image/jpeg")
    } else if b.starts_with(b"GIF87a") || b.starts_with(b"GIF89a") {
        Some("image/gif")
    } else if b.starts_with(b"RIFF") && b.get(8..12) == Some(b"WEBP") {
        Some("image/webp")
    } else {
        None
    }
}

/// `/favicon.ico` of the page's origin.
fn default_icon(page: &Url) -> Option<String> {
    page.join("/favicon.ico").ok().filter(|u| matches!(u.scheme(), "http" | "https")).map(String::from)
}

/// The preview from a page's HTML: Open Graph (then Twitter) tags first, else `<title>`, meta
/// `description`, `<link rel="icon">` (else `/favicon.ico`). Relative URLs are resolved against
/// `<base href>` or `page`. Reads up to `</head>` or `<body>`.
pub fn parse_head(html: &str, page: &Url) -> LinkPreview {
    let lower = html.to_ascii_lowercase();
    let len = html.len();
    let mut meta: HashMap<String, String> = HashMap::new();
    let mut title_tag: Option<String> = None;
    let mut icons: Vec<(u8, String)> = vec![];
    let mut base: Option<Url> = None;
    let mut i = 0;
    while let Some(off) = lower[i..].find('<') {
        let start = i + off;
        let rest = &lower[start..];
        if rest.starts_with("<!--") {
            i = lower[start + 4..].find("-->").map_or(len, |e| start + 4 + e + 3);
            continue;
        }
        let closing = rest.starts_with("</");
        let name_start = start + if closing { 2 } else { 1 };
        let name_end = lower[name_start..].find(|c: char| !(c.is_ascii_alphanumeric() || c == '-' || c == ':')).map_or(len, |e| name_start + e);
        let name = &lower[name_start..name_end];
        if name.is_empty() || !name.starts_with(|c: char| c.is_ascii_alphabetic()) {
            i = start + 1;
            continue;
        }
        let (attrs_end, tag_end) = tag_end(html, name_end);
        if closing {
            if name == "head" {
                break;
            }
            i = tag_end;
            continue;
        }
        match name {
            "body" => break,
            "script" | "style" | "template" | "svg" => {
                let close = format!("</{name}");
                i = lower[tag_end..].find(&close).map_or(len, |e| tag_end + e + close.len());
                continue;
            }
            "title" => {
                let end = lower[tag_end..].find("</title").map_or(len, |e| tag_end + e);
                if title_tag.is_none() {
                    title_tag = Some(html[tag_end..end].to_owned());
                }
                i = end;
                continue;
            }
            "meta" => {
                let attrs = attributes(&html[name_end..attrs_end]);
                let key = attr(&attrs, "property").or_else(|| attr(&attrs, "name")).map(str::to_ascii_lowercase);
                if let (Some(key), Some(content)) = (key, attr(&attrs, "content")) {
                    meta.entry(key).or_insert_with(|| content.to_owned());
                }
            }
            "link" => {
                let attrs = attributes(&html[name_end..attrs_end]);
                let rel = attr(&attrs, "rel").unwrap_or("").to_ascii_lowercase();
                let tokens: Vec<&str> = rel.split_whitespace().collect();
                let rank = if tokens == ["icon"] {
                    0
                } else if tokens.contains(&"icon") {
                    1
                } else if tokens.iter().any(|t| t.starts_with("apple-touch-icon")) {
                    2
                } else {
                    u8::MAX
                };
                if let (true, Some(href)) = (rank != u8::MAX, attr(&attrs, "href")) {
                    icons.push((rank, href.to_owned()));
                }
            }
            "base" if base.is_none() => {
                base = attr(&attributes(&html[name_end..attrs_end]), "href").and_then(|h| page.join(h.trim()).ok());
            }
            _ => {}
        }
        i = tag_end;
    }
    let base = base.as_ref().unwrap_or(page);
    let pick = |keys: &[&str], max: usize| keys.iter().find_map(|k| meta.get(*k).map(|v| clean(v, max)).filter(|v| !v.is_empty()));
    let resolve = |raw: &str| base.join(decode(raw.trim()).trim()).ok().filter(|u| matches!(u.scheme(), "http" | "https")).map(String::from);
    icons.sort_by_key(|(rank, _)| *rank);
    LinkPreview {
        url: page.to_string(),
        title: pick(&["og:title", "twitter:title"], MAX_TITLE).or_else(|| title_tag.map(|t| clean(&t, MAX_TITLE)).filter(|t| !t.is_empty())),
        description: pick(&["og:description", "twitter:description", "description"], MAX_DESCRIPTION),
        site_name: pick(&["og:site_name", "application-name"], MAX_TITLE),
        image: ["og:image:secure_url", "og:image", "og:image:url", "twitter:image", "twitter:image:src"]
            .iter()
            .find_map(|k| meta.get(*k).and_then(|v| resolve(v))),
        favicon: icons.iter().find_map(|(_, h)| resolve(h)).or_else(|| default_icon(page)),
        image_file: None,
    }
}

/// From just after a tag's name: the end of its attributes and the index after its `>` (quotes
/// respected). An unclosed tag runs to the end.
fn tag_end(html: &str, from: usize) -> (usize, usize) {
    let mut quote = None;
    for (j, b) in html.as_bytes()[from..].iter().enumerate() {
        match (quote, b) {
            (Some(q), _) if *b == q => quote = None,
            (Some(_), _) => {}
            (None, b'"' | b'\'') => quote = Some(*b),
            (None, b'>') => return (from + j, from + j + 1),
            _ => {}
        }
    }
    (html.len(), html.len())
}

/// A tag's attributes: names in lowercase, values as written (quoted or not; entities not decoded).
fn attributes(s: &str) -> Vec<(String, &str)> {
    let b = s.as_bytes();
    let mut out = vec![];
    let mut i = 0;
    let skip_ws = |mut i: usize| {
        while i < b.len() && (b[i].is_ascii_whitespace() || b[i] == b'/') {
            i += 1;
        }
        i
    };
    loop {
        i = skip_ws(i);
        if i >= b.len() {
            break;
        }
        let start = i;
        while i < b.len() && !b[i].is_ascii_whitespace() && b[i] != b'=' && b[i] != b'/' {
            i += 1;
        }
        let name = s[start..i].to_ascii_lowercase();
        while i < b.len() && b[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= b.len() || b[i] != b'=' {
            out.push((name, ""));
            continue;
        }
        i += 1;
        while i < b.len() && b[i].is_ascii_whitespace() {
            i += 1;
        }
        let value = if i < b.len() && (b[i] == b'"' || b[i] == b'\'') {
            let q = b[i];
            let vstart = i + 1;
            let vend = b[vstart..].iter().position(|c| *c == q).map_or(b.len(), |e| vstart + e);
            i = (vend + 1).min(b.len());
            &s[vstart..vend]
        } else {
            let vstart = i;
            while i < b.len() && !b[i].is_ascii_whitespace() {
                i += 1;
            }
            &s[vstart..i]
        };
        if !name.is_empty() {
            out.push((name, value));
        }
    }
    out
}

fn attr<'a>(attrs: &'a [(String, &'a str)], name: &str) -> Option<&'a str> {
    attrs.iter().find(|(n, _)| n == name).map(|(_, v)| *v)
}

/// Decodes entities, joins whitespace and cuts to `max` characters (with "…").
fn clean(raw: &str, max: usize) -> String {
    let text = decode(raw).split_whitespace().collect::<Vec<_>>().join(" ");
    if text.chars().count() <= max {
        return text;
    }
    let mut cut: String = text.chars().take(max - 1).collect();
    cut.push('…');
    cut
}

/// HTML character references: the common named ones and numeric ones. Others stay as written.
fn decode(s: &str) -> String {
    if !s.contains('&') {
        return s.to_owned();
    }
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(at) = rest.find('&') {
        out.push_str(&rest[..at]);
        rest = &rest[at..];
        let end = rest[1..].find(|c: char| !(c.is_ascii_alphanumeric() || c == '#')).map(|e| e + 1);
        let decoded = end.filter(|e| rest[*e..].starts_with(';')).and_then(|e| {
            let name = &rest[1..e];
            let ch = match name {
                "amp" => Some('&'),
                "lt" => Some('<'),
                "gt" => Some('>'),
                "quot" => Some('"'),
                "apos" => Some('\''),
                "nbsp" => Some(' '),
                "ndash" => Some('–'),
                "mdash" => Some('—'),
                "hellip" => Some('…'),
                "rsquo" => Some('’'),
                "lsquo" => Some('‘'),
                "rdquo" => Some('”'),
                "ldquo" => Some('“'),
                n if n.starts_with("#x") || n.starts_with("#X") => u32::from_str_radix(&n[2..], 16).ok().and_then(char::from_u32),
                n if n.starts_with('#') => n[1..].parse().ok().and_then(char::from_u32),
                _ => None,
            };
            ch.map(|c| (c, e + 1))
        });
        match decoded {
            Some((c, used)) => {
                out.push(c);
                rest = &rest[used..];
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn page() -> Url {
        Url::parse("https://example.test/blog/post?id=1").unwrap()
    }

    #[test]
    fn open_graph_tags_win() {
        let html = r#"<!doctype html><html><head>
            <meta charset="utf-8">
            <title>Fallback title</title>
            <meta name="description" content="Fallback description">
            <meta property="og:title" content="A made-up post &amp; more">
            <meta property="og:description" content='Line one
                line two'>
            <meta property="og:image" content="/img/cover.png">
            <meta property="og:site_name" content="Example Blog">
            <link rel="shortcut icon" href="/favicon-32.png">
            <link rel="icon" href="icon.svg">
        </head><body><meta property="og:title" content="not in head"></body></html>"#;
        let p = parse_head(html, &page());
        assert_eq!(p.url, "https://example.test/blog/post?id=1");
        assert_eq!(p.title.as_deref(), Some("A made-up post & more"));
        assert_eq!(p.description.as_deref(), Some("Line one line two"));
        assert_eq!(p.site_name.as_deref(), Some("Example Blog"));
        assert_eq!(p.image.as_deref(), Some("https://example.test/img/cover.png"));
        // A plain `icon` beats `shortcut icon`; relative to the page.
        assert_eq!(p.favicon.as_deref(), Some("https://example.test/blog/icon.svg"));
    }

    #[test]
    fn falls_back_to_title_description_and_favicon_ico() {
        let html = "<html><head><TITLE>  Plain\n page  </TITLE><META NAME=Description CONTENT=\"Short text\"></head><body></body></html>";
        let p = parse_head(html, &page());
        assert_eq!(p.title.as_deref(), Some("Plain page"));
        assert_eq!(p.description.as_deref(), Some("Short text"));
        assert_eq!(p.site_name, None);
        assert_eq!(p.image, None);
        assert_eq!(p.favicon.as_deref(), Some("https://example.test/favicon.ico"));
    }

    #[test]
    fn skips_scripts_comments_and_body() {
        let html = r#"<head>
            <!-- <meta property="og:title" content="in a comment"> -->
            <script>var s = "<meta property='og:title' content='in a script'>";</script>
            <style>a > b { color: red }</style>
            <meta content="Real title" property="og:title"/>
        </head>
        <body><title>body title</title></body>"#;
        let p = parse_head(html, &page());
        assert_eq!(p.title.as_deref(), Some("Real title"));
    }

    #[test]
    fn no_head_tags_and_cut_pages_still_parse() {
        let p = parse_head("<title>Only a title", &page());
        assert_eq!(p.title.as_deref(), Some("Only a title"));
        let p = parse_head(r#"<meta property="og:title" content="Cut"><meta property="og:image" content="https://cdn.exa"#, &page());
        assert_eq!(p.title.as_deref(), Some("Cut"));
        let p = parse_head("", &page());
        assert_eq!(p.title, None);
        let p = parse_head("<<>><a <b =", &page());
        assert_eq!(p.title, None);
    }

    #[test]
    fn base_href_and_twitter_tags() {
        let html = r#"<head><base href="https://cdn.example.test/assets/">
            <meta name="twitter:title" content="Tweet title">
            <meta name="twitter:image" content="pic.jpg">
            <link rel="apple-touch-icon" href="touch.png"></head>"#;
        let p = parse_head(html, &page());
        assert_eq!(p.title.as_deref(), Some("Tweet title"));
        assert_eq!(p.image.as_deref(), Some("https://cdn.example.test/assets/pic.jpg"));
        assert_eq!(p.favicon.as_deref(), Some("https://cdn.example.test/assets/touch.png"));
    }

    #[test]
    fn refuses_non_web_image_urls_and_decodes_entities() {
        let html = r#"<head><meta property="og:image" content="javascript:alert(1)">
            <title>Caf&#233; &#x2014; &quot;menu&quot; &unknown; &amp</title></head>"#;
        let p = parse_head(html, &page());
        assert_eq!(p.image, None);
        assert_eq!(p.title.as_deref(), Some("Café — \"menu\" &unknown; &amp"));
    }

    #[test]
    fn long_text_is_cut() {
        let long = "word ".repeat(400);
        let html = format!(r#"<head><meta property="og:description" content="{long}"></head>"#);
        let d = parse_head(&html, &page()).description.unwrap();
        assert_eq!(d.chars().count(), MAX_DESCRIPTION);
        assert!(d.ends_with('…'));
    }

    #[test]
    fn non_ascii_text_keeps_its_characters() {
        let html = "<head><title>Ünïcödé – 日本語</title><meta property=\"og:site_name\" content=\"Ström\"></head>";
        let p = parse_head(html, &page());
        assert_eq!(p.title.as_deref(), Some("Ünïcödé – 日本語"));
        assert_eq!(p.site_name.as_deref(), Some("Ström"));
    }

    #[test]
    fn fetch_urls_are_https() {
        assert_eq!(fetch_url("http://example.test/a").unwrap().as_str(), "https://example.test/a");
        assert_eq!(fetch_url(" https://example.test ").unwrap().as_str(), "https://example.test/");
        assert!(fetch_url("file:///etc/hosts").is_err());
        assert!(fetch_url("not a url").is_err());
    }

    #[test]
    fn sniffs_image_types() {
        assert_eq!(sniff_image(b"\x89PNG\r\n\x1a\nrest"), Some("image/png"));
        assert_eq!(sniff_image(&[0xFF, 0xD8, 0xFF, 0xE0]), Some("image/jpeg"));
        assert_eq!(sniff_image(b"GIF89a.."), Some("image/gif"));
        assert_eq!(sniff_image(b"RIFF\0\0\0\0WEBPVP8 "), Some("image/webp"));
        assert_eq!(sniff_image(b"<svg"), None);
    }
}
