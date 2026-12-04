//! `harness-embed --model <dir> [--threads N]`: the embedding helper for semantic search.
//! Harness downloads it apart from the app and runs it as a child process. Protocol: one JSON
//! object per line on stdin/stdout (`protocol.rs`). Logs go to stderr only. No network, no
//! file writes.

mod bert;
mod protocol;

use std::path::PathBuf;
use std::process::ExitCode;

use protocol::{Line, serve, write_line};

const DEFAULT_THREADS: usize = 2;

/// Env vars that size the thread pools: rayon and candle's own pool (both read at first use),
/// and Accelerate's BLAS on macOS.
const THREAD_VARS: &[&str] = &["RAYON_NUM_THREADS", "CANDLE_NUM_THREADS", "VECLIB_MAXIMUM_THREADS"];

struct Args {
    model: PathBuf,
    threads: usize,
}

fn parse_args(mut args: impl Iterator<Item = String>) -> Result<Args, String> {
    let (mut model, mut threads) = (None, DEFAULT_THREADS);
    while let Some(arg) = args.next() {
        let mut value = |name: &str| args.next().ok_or_else(|| format!("{name} needs a value"));
        match arg.as_str() {
            "--model" => model = Some(PathBuf::from(value("--model")?)),
            "--threads" => {
                threads = value("--threads")?.parse().ok().filter(|n| *n > 0).ok_or("--threads needs a number > 0")?;
            }
            other => return Err(format!("unknown argument {other:?}; usage: harness-embed --model <dir> [--threads N]")),
        }
    }
    Ok(Args { model: model.ok_or("--model <dir> is required")?, threads })
}

/// The thread pools read their size from env vars, and setting env in-process needs `unsafe`.
/// So the process replaces itself once with the vars set. Returns only if no restart was needed
/// or the restart failed (then the default pool sizes apply).
fn limit_threads(threads: usize) {
    let want = threads.to_string();
    if THREAD_VARS.iter().all(|k| std::env::var(k).is_ok_and(|v| v == want)) {
        return;
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        match std::env::current_exe() {
            Ok(exe) => {
                let mut cmd = std::process::Command::new(exe);
                cmd.args(std::env::args_os().skip(1));
                for k in THREAD_VARS {
                    cmd.env(k, &want);
                }
                let err = cmd.exec();
                eprintln!("harness-embed: restart with {threads} threads failed: {err}");
            }
            Err(err) => eprintln!("harness-embed: cannot find own path to limit threads: {err}"),
        }
    }
}

fn main() -> ExitCode {
    let stdout = std::io::stdout().lock();
    let args = match parse_args(std::env::args().skip(1)) {
        Ok(args) => args,
        Err(error) => {
            let mut stdout = stdout;
            let _ = write_line(&mut stdout, &Line::Fatal { error });
            return ExitCode::from(1);
        }
    };
    limit_threads(args.threads);
    let started = std::time::Instant::now();
    let load = || {
        let embedder = bert::BertEmbedder::load(&args.model);
        eprintln!("harness-embed: model load {:?}, {} threads", started.elapsed(), args.threads);
        embedder
    };
    match serve(load, std::io::stdin().lock(), stdout) {
        Ok(code) => ExitCode::from(code as u8),
        Err(err) => {
            // Stdout closed (the Harness went away) or stdin broke: nothing left to answer.
            eprintln!("harness-embed: io error: {err}");
            ExitCode::from(1)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(args: &[&str]) -> Result<Args, String> {
        parse_args(args.iter().map(|s| s.to_string()))
    }

    #[test]
    fn parses_args() {
        let a = parse(&["--model", "/m"]).expect("ok");
        assert_eq!((a.model, a.threads), (PathBuf::from("/m"), 2));
        let a = parse(&["--threads", "4", "--model", "/m"]).expect("ok");
        assert_eq!(a.threads, 4);
        assert!(parse(&[]).is_err());
        assert!(parse(&["--model"]).is_err());
        assert!(parse(&["--model", "/m", "--threads", "0"]).is_err());
        assert!(parse(&["--model", "/m", "--x"]).is_err());
    }
}
