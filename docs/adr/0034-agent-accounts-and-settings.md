# Agent accounts and settings

Users run one Agent with more than one sign-in (work and personal), want Agent settings (env vars, experimental switches) without editing shell files, and need secrets out of files and out of `ps`. The Agent's own config folder holds its sign-in, so an account is a folder plus env.

**Decision:** the user's Agent choices live in `agent-settings.json` per Agent id (`agent_prefs.rs`): catalog options, env rows, Agent Accounts, the default account and Folder Rules. Machine state (last check, sign-in seen per account) lives in `agent-state.json`. Every field has a default and unknown fields are kept on save, so older and newer files load. A value a newer build added to an enum (an update setting, a sign-in state) reads as the default and is written back as it was until the user changes it; an account whose `home` kind is unknown is kept as written, shows as `Unknown` and cannot start a Session (it is never read as another kind, which would point the Agent at another folder). Prefs of a removed Agent are kept for a reinstall.

**Env precedence**, later wins: host env minus `stripped_env`; `PATH`; Harness quirk env; the launch spec's env (registry recipe or Custom Agent); Agent values (catalog options, then env rows for all accounts); account values (the account's config folder var, then its env rows); call overrides (the check's HOME, an auth method's env). A name the user sets is never stripped. Changes apply to new Agent processes; running ones keep their values until restarted (they show as stale).

**Accounts.**
- An account is `{ id, name, home }`. `home` is `Inherit` (nothing set: the Agent's own folder, shared with its terminal CLI), `Managed` (`<data dir>/agent-homes/<agent>/<account>/`, made on first use) or `Folder { path }`. A folder must be a full path (`/...` or `~/...`); a folder equal to the Agent's own default is stored as `Inherit`.
- Which env var moves the folder, and the default folder, are Agent facts in `agent_quirks.rs` (`home_env`, `default_home`): `CLAUDE_CONFIG_DIR` for Claude Code; `CODEX_HOME` for codex-acp (it loads config through codex-core, whose `find_codex_home` reads `CODEX_HOME`; the folder must exist). Agents without a known var get env-only accounts.
- With none stored, an Agent has one implicit account `default` (`Inherit`). Adding the first account stores the implicit one too, so the old sign-in stays pickable.
- `SessionMeta.account` records the account. `None` (every Session from before accounts) means "the Agent's own folder, nothing set", not "the default account", so old Sessions keep resuming against the folder they were created with.
- A new Session takes the account the user picked, else the first Folder Rule that matches the user's source folder (never the Worktree path, which is inside the data dir), else the default account. A Quick Session has no folder of the user's: it takes the quick default (`quick-agent.json`) when it names that Agent, else the default account. A Sub Session on the same Agent keeps its parent's account; on another Agent it uses that Agent's rules.
- An account cannot be removed while unarchived Sessions use it; a managed folder stays on disk. A Session whose account is gone fails to start with "This Session's account was removed". A removed account's id is remembered (`removed_accounts`) and never given to a new account, so an archived Session of it does not start on another account.
- Sign-in status is passive (only for Sessions with an account; a Session from before accounts notes nothing): an `AuthRequired` in a Session marks its account `needs_sign_in`, a started Agent Session or a terminal sign-in marks it `ready`. "Sign in" in the settings opens a Quick Session on that account, so the Agent's own sign-in card shows. Remembered ACP config (model, mode) stays per Agent.

**Catalog.** `agent-options.json`, loaded by `agent_quirks::catalog`, lists settings with a known env var per registry Agent. It is data about env vars, not ACP handling. Custom Agents have none.

**Env and secrets.** Values reach the Agent as process env (`AcpAgentConfig::envs`, `CommandBuilder::env`), never argv; `/usr/bin/env` gets only `-u` names, the program and its args. Secret rows keep their value in the Keychain (service `dev.dswbx.harness.agent-env`, key `<agent>/<account or *>/<NAME>`). A terminal sign-in script reads secrets with `security` when it runs; no value is written into it. The conformance check runs without user layers.

## Considered Options

- A HOME per account: it separates sign-ins, but every other tool the Agent runs (git, ssh, gh) loses the user's config.
- Env in `agents.json`: a registry update rewrites the record's env with the recipe's.
- Probing sign-in status in the background: it starts Agent Sessions the user did not ask for, which may show in the Agent's own history.
