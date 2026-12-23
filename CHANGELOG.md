# Changelog

## Unreleased

- The instructions `install-hooks` writes and `fleet --help` now name every supported CLI, taken from the adapters: which ones can be spawned and which open sessions can be messaged. `spawn` is now one of the everyday commands in the instructions. Run `fleet install-hooks` again to refresh them.
- Rewrote the README opening around subagents, with a new bill-splitter demo.

## 1.0.1

- Updated the README opening and added a tool comparison checked in December 2026.
- Unnamed Claude sessions now reuse the folder name or lowest suffix held by a dead Claude entry from the same folder whose inbox socket is gone. Live entries, explicit names, Codex and OpenCode naming are unchanged.
- Clarified Copilot messaging limits, updated the package description and help headline, and added the side-by-side sessions demo at the top of the README.

## 1.0.0

First stable release.

- Aligned project agent configuration with the installed AgentSync/Exuno 0.47.0 engine and regenerated instructions.
- `install-hooks` now detects and safely merges Codex JSON SessionStart hooks, respects `CODEX_HOME`, and avoids duplicating existing registration hooks. Updated managed instructions for ACP messaging and missing vendor CLIs.
- Claude `--mcp <names>` no longer needs `--mcp-config`: fleet takes the chosen definitions from `~/.claude.json` (`mcpServers`) and passes them under `--strict-mcp-config`, as it already selected by name for Codex and Copilot. New `fleet mcp list [--vendor <v>]` prints the names `--mcp` accepts per vendor (names only).
- Copilot `--mcp` now turns off every MCP server `copilot mcp list --json` reports that wasn't chosen (user config, trusted workspace, plugins), not just the ones in `--mcp-config`. `--mcp none` and `--mcp <its own server>` no longer need a file; choosing a Copilot built-in is refused (exit 3).
- `--sandbox workspace-write` now auto-approves where the vendor supports it: Claude uses `--permission-mode auto` (feature `claude.auto-mode`, else `acceptEdits`) and Codex uses `--approve-for-me` (feature `codex.approve-for-me`, codex >= 0.169.0, else `-s workspace-write`). Read-only mappings are unchanged.
- Added `--mcp <a,b|none>` and `--mcp-config <file>` to `spawn` and `resume`, and `mcp`/`mcpConfig` to workflow `agent()`, to start a worker with only the chosen MCP servers. Claude, Codex and Copilot map them to their own flags; OpenCode refuses (exit 3). `resume` keeps the saved selection unless overridden.
- The npm package, tarball and release ZIP are named `agent-fleet-cli`. The command and the install directory (`share/fleet/<version>`) are named `fleet`.

- Fixed lost registry updates when fleet processes run at once (session-start hooks, `--bg` writers finishing, `register`/`rename`/`clean`). All registry changes now run under a lock file; a crashed holder's lock is broken automatically.
- Fixed two sessions starting in the same directory at once claiming the same phonebook name.
- Fixed `fleet inbox --drain` losing a message delivered while it was draining.
- `fleet spawn` no longer overwrites a run that is still running or still owns a saved vendor session. An explicit `--name` is refused with the `stop`/`clean` command to run; the default handle moves to `<vendor>-spawn-2`, `-3`, ….
- Verified OpenCode 2.2.7 under concurrency: 24 parallel workflow agents, 16 parallel tool-using agents, 10 overlapping background ACP runs including steering, stop/resume and writes, and a killed workflow resumed from its journal. No database contention or leaked sessions.
- Fixed missing vendor CLIs and other child-start errors to fail only the affected run. Foreground commands exit 1 with the reason; workflow agents return `null` while parallel agents continue; background and kept runs finish as `failed` and cannot resume without a recorded session id.
- Added OpenCode, tested at 2.2.7: foreground/background spawn, resume, persistence lifetimes, session deletion and workflow `agent(prompt, {vendor: 'opencode'})`.
- OpenCode background agents support ACP steering and queued messages, with model, effort and agent mode configured before prompting. ACP cost reports the session cost so far.
- Added OpenCode shared-service messaging, registration and self-renaming; live send wakes idle sessions and waits for busy sessions to finish their turn, matching Claude/Codex. `install-hooks` installs a self-registration plugin that also registers first sessions on turn start (the plugin loads lazily, after the first `session.created`), plus a managed `AGENTS.md` block. Private sessions remain addressable only through a running fleet ACP handle.
- Fixed generic ACP resume cwd: session loading falls back to the run's recorded directory before the shell's cwd. Copilot `--bg` resume now loads in its original directory when no saved or explicit cwd is supplied; non-ACP commands are unchanged.
- Documented OpenCode model variants, unsupported explicit default context, version gates and agent permission policies: read-only is not an OS sandbox, and workspace-write does not confine filesystem writes.
- Fixed live Claude inbox discovery on macOS: scan `cc-socks` under `XDG_RUNTIME_DIR`, then `CLAUDE_CODE_TMPDIR`, then `/tmp`, plus `/tmp/cc-socks-<uid>` (Termux: `$PREFIX/tmp/cc-socks-<uid>`). `FLEET_SOCKET_DIR` retains its directory and `-<uid>` override; environment variables are read at discovery time.
- Added `joinLive` and `steerOwned` capabilities; `liveMessaging` remains a deprecated alias of `joinLive`.
- Added generic Agent Client Protocol (ACP) transport for background agents.
- Copilot `--bg` runs use ACP behind the `copilot.acp` feature gate (detected on 1.0.107).
- `fleet send` interrupts and steers a running ACP agent by default; `--queue` waits for the current turn to end.
- Added a per-run Unix socket (0600 inside the 0700 runs directory), removed when the run exits; no daemon is involved.
- Stopping an ACP run cancels its turn before ending the agent; queued messages are discarded.
- Copilot background resume uses ACP `session/load` when the gate is enabled, preserving prior work.
- Reworded the Copilot send refusal to distinguish fleet-owned background agents from interactive sessions, which still cannot be messaged or registered.
- Added `--context long|default` (default `long`, asking for the 1M-token window where fleet can choose it; unsupported explicit `default` is refused).
- Added per-vendor feature detection, `FLEET_FEATURES`, and doctor `installed`/`tested`/`status`/`features` fields.
- Added a once-per-vendor warning for versions newer than the tested maximum.
- Added Copilot 1.x JSON progress with premium-request usage, a session id chosen up front, `--reasoning-effort` and `--context`, each selected by an independent feature gate. Disabled gates retain their legacy fallback.
- Copilot `--effort` is refused on old/missing CLIs or disabled gates, with an upgrade/install hint or instructions to remove the override. Available settings are forwarded verbatim.
- Codex `--context default` is refused because fleet cannot reset its configured window for one run.
- Claude `opus`/`sonnet` aliases become `[1m]` by default; arbitrary model ids are preserved.
- Workflow calls without `context` (or with `context: 'long'`) keep their journal keys and now run with long context; old journals still resume. Copilot's long context may increase premium usage.
- `VENDOR_CAPS` rows gain `context`; run `_meta.stream` records live progress support.
- Internal: vendors are adapter objects; core has no vendor branches.
- Discovered `list` rows follow adapter order: Claude sockets before the Codex index.
- Deleting a session for an unknown vendor now returns `false` instead of attempting Claude transcript deletion.
- `rename --vendor <unknown>` now uses the default self-identifying vendor (Claude).
- Copilot CLI added as a vendor (spawn fg/--bg, resume, persist modes, clean, workflow).
- `VENDOR_CAPS` capability table; `fleet doctor` reports capabilities.
- New exit code 3 for unsupported vendor operations.
- Workflow `agent()` with an unknown vendor now throws instead of running Codex.

## 0.1.0 — release preparation

Standalone packaging, neutral examples, documented dependencies and a manual
release workflow. This version is prepared locally and has not been published.
