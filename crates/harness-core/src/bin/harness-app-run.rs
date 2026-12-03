//! The App supervisor (see `harness_core::apps::supervisor`); the app binary has the same as `harness app-run`.

fn main() {
    harness_core::apps::supervisor::run(std::env::args().skip(1))
}
