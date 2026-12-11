//! The bodies of `Harness::execute_inner`'s arms, one method per Command, grouped by domain.

mod agents;
mod apps;
mod artifacts;
mod frontend;
mod git;
mod linear;
mod search;
mod sessions;
mod settings;
mod tasks;
mod terminals;
mod voice;

pub(super) use search::start_search;
