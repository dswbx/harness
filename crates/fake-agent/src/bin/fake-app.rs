//! A scripted App for the Harness App tests: an HTTP server on `$PORT` that serves a page, bytes, the
//! Host and Origin headers it got and an upgrade that echoes. It starts a child (`sleep`) and prints its pid,
//! so tests can check that stopping the App ends what it started.
//!
//! Flags: `--ignore-port` listens on a port of its own instead; `--never-listen` does not listen.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};

const PAGE: &str = "<!doctype html><html><head><title>Fake app</title></head><body><h1>Todos</h1></body></html>";
/// Bytes that look like a page but are not one.
const BYTES: &[u8] = b"\x00\x01<head>\xff\xfe";

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let flag = |f: &str| args.iter().any(|a| a == f);
    let mut child = std::process::Command::new("sleep").arg("600").spawn().expect("spawn sleep");
    println!("child {}", child.id());
    std::thread::spawn(move || child.wait());
    eprintln!("\x1b[33mwarming up\x1b[0m");
    if flag("--never-listen") {
        loop {
            std::thread::park();
        }
    }
    let port = if flag("--ignore-port") { 0 } else { std::env::var("PORT").ok().and_then(|p| p.parse().ok()).expect("PORT") };
    let listener = TcpListener::bind(("127.0.0.1", port)).expect("bind");
    println!("listening on {}", listener.local_addr().expect("addr").port());
    for stream in listener.incoming().flatten() {
        std::thread::spawn(move || serve(stream));
    }
}

fn serve(mut stream: TcpStream) {
    let mut reader = BufReader::new(stream.try_clone().expect("clone"));
    let mut head = Vec::new();
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line).unwrap_or(0) == 0 {
            return;
        }
        if line == "\r\n" {
            break;
        }
        head.push(line.trim_end().to_owned());
    }
    let path = head.first().and_then(|l| l.split(' ').nth(1)).unwrap_or("/").to_owned();
    let header = |name: &str| {
        head.iter().find_map(|l| l.split_once(':').filter(|(k, _)| k.eq_ignore_ascii_case(name)).map(|(_, v)| v.trim().to_owned())).unwrap_or_default()
    };
    let respond = |stream: &mut TcpStream, ctype: &str, extra: &str, body: &[u8]| {
        let _ = write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: {ctype}\r\nContent-Length: {}\r\n{extra}Connection: close\r\n\r\n", body.len());
        let _ = stream.write_all(body);
    };
    match path.as_str() {
        "/" => respond(
            &mut stream,
            "text/html; charset=utf-8",
            "X-Frame-Options: DENY\r\nContent-Security-Policy: default-src 'self'; frame-ancestors 'none'\r\n",
            PAGE.as_bytes(),
        ),
        "/bytes" => respond(&mut stream, "application/octet-stream", "", BYTES),
        "/host" => respond(&mut stream, "text/plain", "", header("host").as_bytes()),
        "/origin" => respond(&mut stream, "text/plain", "", header("origin").as_bytes()),
        "/ws" if header("upgrade").eq_ignore_ascii_case("websocket") => {
            let _ = stream.write_all(b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n");
            // Bytes the reader already buffered come first.
            let pending = reader.buffer().to_vec();
            let _ = stream.write_all(&pending);
            let mut buf = [0u8; 1024];
            loop {
                match reader.get_mut().read(&mut buf) {
                    Ok(0) | Err(_) => return,
                    Ok(n) => {
                        if stream.write_all(&buf[..n]).is_err() {
                            return;
                        }
                    }
                }
            }
        }
        _ => {
            let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        }
    }
}
