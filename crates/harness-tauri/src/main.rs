#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // `harness mcp-shim`: stdio proxy to the Harness MCP for Agents without HTTP MCP.
    if std::env::args().nth(1).as_deref() == Some("mcp-shim") {
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().expect("runtime");
        if let Err(e) = rt.block_on(harness_core::mcp::run_shim()) {
            eprintln!("mcp-shim: {e:#}");
            std::process::exit(1);
        }
        return;
    }
    // `harness app-run --parent <pid> -- <command>`: runs an App and ends it when the Harness dies (ADR 0035).
    if std::env::args().nth(1).as_deref() == Some("app-run") {
        harness_core::apps::supervisor::run(std::env::args().skip(2));
    }
    // `harness voice list|replay ...`: read Voice Bundles to debug voice input (docs/debugging.md).
    if std::env::args().nth(1).as_deref() == Some("voice") {
        let args: Vec<_> = std::env::args_os().skip(2).collect();
        std::process::exit(harness_tauri::voice_cli::run(&args));
    }
    // `harness diff|new [dir]`, `--help`, `--version`; with no command, a running instance of this
    // data dir comes to the front instead of a second app starting (ADR 0030).
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    if let Some(code) = harness_tauri::cli::client(&args) {
        std::process::exit(code);
    }
    harness_tauri::run()
}
