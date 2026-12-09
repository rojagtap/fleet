# fleet — agent context

Read this first. It is enough to start changing fleet without exploring the repo. Deeper references are linked
at the end; the code is the final authority when this file and the code disagree.

## What fleet is

A **zero-dependency Node CLI** (Node ≥ 20) that brokers coding-agent CLIs on one machine: Claude Code, Codex,
GitHub Copilot CLI and OpenCode. It lets one session message another, spawns one-shot or background agents of
any vendor, resumes interrupted runs in their saved vendor session, and runs resumable multi-agent JS workflows.

- **No daemon, no HTTP server, no MCP.** State is files under `~/.fleet/` (or `FLEET_DATA_DIR`). The only listener
  fleet ever opens is a per-run 0600 Unix socket owned by a `--bg` ACP run, alive only while that run lives.
- **A CLI, not an MCP server** — deliberately (some environments disallow local MCP servers, and MCP can't wake an agent).
- **Waking a live session always uses the vendor's own mechanism** (Claude inbox socket, `codex queue`, OpenCode
  background-service API). fleet never reverse-engineers a vendor.
- **Zero runtime dependencies.** No npm packages, no TOML/YAML/SQLite parser. `fleet` is one file plus `ui.js`.

## Layout

| Path | What it is |
|---|---|
| `fleet` | The whole CLI (~2.6k lines). Core + vendor adapters + `module.exports` for tests. |
| `ui.js` | Pure terminal renderer for `dashboard` (no I/O decisions). |
| `test.js` | Legacy pure-function checks (`ALL PASS: N passed`). |
| `tests/*.test.js` | `node --test` suites. One file per area: `adapters` (contract + vendor-free core scan), `golden` (pinned command building), `translation`, `registry`, `acp*`, per-vendor (`copilot*`, `opencode*`), `missing-cli`, `session-id`, `sockdir`, `startup`, `ui`. |
| `tests/fixtures/` | Real captured vendor output (help text, JSON streams, ACP transcripts), fake vendor binaries, `golden.json`. |
| `docs/commands.md` | User reference: every command, flag, per-vendor mapping table, exit codes, files, limits. |
| `docs/architecture.md` | Adapter contract in prose, feature resolution, per-vendor output/session notes, ACP, "Adding a vendor/feature gate". |
| `examples/*.wf.js` | Workflow script examples. |
| `install.py`, `tools/build_release.py`, `release.json`, `dist/` | Installer and release packaging. `dist/` is generated — never edit by hand. |
| `CHANGELOG.md` | Add an `Unreleased` line for every user-visible change. |

## How `fleet` is organised

Banner comments (`// ----` + title) split the file into sections, in this order:
paths & utils → registry (the only persistent state) → register → list → deliver/send → render → spawn →
ACP transport → stop → workflow → status → resume → clean → install-hooks → **vendor adapters** → arg parsing/help/main.

**Core vs adapters is the central rule.** Everything vendor-specific lives between
`// ===== vendor adapters: BEGIN =====` and `// ===== vendor adapters: END =====`, as one object per vendor
(`CLAUDE`, `CODEX`, `COPILOT`, `OPENCODE`) plus that vendor's private helpers. `ADAPTERS` maps id → object and
sets display/discovery order. Core never names a vendor; it calls adapter fields:

- **Core owns:** CLI parsing/validation, the registry, run/workflow records and journals, persistence policy
  (`--persist`), process spawning and exit handling, payload formatting, rendering, refusals (exit 3).
- **Adapters own:** argv translation (`head`, ordered `steps`, `tail`), output parsing (`parser(vi)`), session
  storage (`prepareRun`, `sessionExists`, `deleteSession`), live delivery (`deliver`, `reachable`, `resolve`,
  `discover`), self-identification (`self`), hook installation (`installHooks`), ACP settings (`acp.*`),
  pre-spawn validation (`check`), id shape (`sessionIdPattern`, `shortId`), and all vendor-facing text (`text.*`).

The full field list is the **adapter-contract comment** at the top of the adapter section. Every optional field
must be listed there, have one purpose, and keep the old behaviour when absent.

### Two gating layers (how a vendor says "I can't")

- **`caps`** — what the vendor fundamentally can or can't do (`joinLive`, `steerOwned`, `effort`, `context`,
  `nativeEphemeral`, `sandbox`, …). Read only through `capsOf(vendor)`.
- **`features`** — version-dependent behaviour: `{id, since, verified, probe?, caps?, param?, fix?}`. Resolved
  once per vendor (`vendorInfo(v)` → `vi.on(id)`) from `FLEET_FEATURES` override > `--help` probe > version.
  A feature may lift a cap. Adapters read `vi.on('<vendor>.<feature>')` inside steps/parsers.
- An unsupported request is an **exit-3 refusal** with what / why / what to do instead (`text.refusals`).
  If switching a feature off would silently weaken a guarantee (e.g. read-only), refuse instead of degrading.

**Recipes (exact syntax):**

- *No live messaging:* set `caps.joinLive: false` (`capsOf` derives the deprecated `liveMessaging` alias from it) and omit
  `deliver`/`reachable`/`resolve`/`discover`/`self`/`installHooks`. Core then refuses `send` and `register` via
  `text.refusals['send' | 'send-running' | 'register']` — supply those keys. Without ACP, also `caps.steerOwned: false`.
- *A flag that only exists from version X (e.g. `--effort` from 3.0):* `caps.effort: false` statically, plus
  `features: [{ id: '<vendor>.effort', since: '3.0.0', verified: '<version you ran>', probe: /--effort\b/,
  caps: { effort: true }, param: '--effort', fix: '<upgrade command>' }]`. With `param` set, core generates the
  refusal itself (installed too old / disabled by `FLEET_FEATURES` / CLI missing); the step reads
  `vi.on('<vendor>.effort')`. Versions must be three-part `X.Y.Z` (`cmpVersion` compares exactly three numbers — write `3.0.0`, not `3.0`); omit `probe` unless
  `--help` reliably lists the flag. Gated params are `GATED_PARAMS` (`effort`, `context`).
- *Refusal keys core may look up:* `send`, `send-running`, `register`, plus `effort`/`context` when they are not
  feature-gated. Shape: `ctx => ({ head: '<what + why>', hint: '  <what to do instead>' })`.

### One fleet vocabulary, translated per vendor

`--model`, `--effort`, `--context long|default`, `--sandbox read-only|workspace-write`, `--persist
ephemeral|auto|keep`, `--cwd`, resume. Core builds a `spec` (`spawnSpec(opts)`); each adapter step maps one key to
argv. Per-vendor mapping tables live in `docs/commands.md`. `--sandbox read-only` is an OS sandbox only for Codex;
for the others it's a permission mode/tool policy, and the docs say so plainly.

### Messaging model

- `joinLive` — deliver into a session fleet does **not** own (user's interactive session). Never interrupts:
  idle sessions wake, busy ones read it when their turn ends. `--queue` is refused for these (nothing to change).
- `steerOwned` — deliver into a running `fleet spawn … --bg` run over ACP. Default **interrupts and steers**;
  `--queue` waits for the turn to end.
- Self-registration: vendor SessionStart hooks (Claude/Codex) or an OpenCode plugin (written by `fleet
  install-hooks`) call `fleet register-hook --vendor <v>` with JSON on stdin.

### Lifetimes and failure

`--persist ephemeral` (foreground default) saves nothing; `auto` (`--bg`/workflow default) keeps the vendor session
until success, then deletes it; `keep` keeps it. Run states: `running`, `done`, `failed`, `stopped`, `interrupted`.
A vendor CLI that isn't installed fails **only that run** (fg: exit 1; workflow `agent()` → `null`; `--bg` → `failed`)
and commands that don't name a vendor stay silent.

## Design principles (enforced in review)

1. **Core is vendor-free in names and in logic.** A hook that only makes sense for one vendor is vendor logic in
   disguise. Add a core capability only if it is meaningful for every vendor — support it for all or none.
2. **A new vendor honours existing command semantics.** It adapts to fleet's contract; fleet does not grow flags
   for one vendor's behaviour (e.g. OpenCode live `send` uses `delivery:"queue"` to match Claude/Codex).
3. **Interface segregation.** Prefer an existing seam (`env` as a function, `prepareRun`, ACP `session/set_config_option`)
   over a new field. New fields: optional, single-purpose, documented in the contract comment, default = old behaviour.
4. **Never regenerate other vendors' golden entries.** `tests/fixtures/golden.json` pins command building; a change
   for one vendor may only add keys for that vendor. Diff it against the previous version before committing.
5. **Tests never need a vendor CLI, a network or a model.** Use captured fixtures and fake binaries on a temp PATH.
   Fakes must match **observed** vendor behaviour, not the documented shape.
6. **Honest limits.** Document what a mapping really guarantees; refuse rather than pretend.
7. **No machine-specific paths, user names, hosts or secrets** in shipped files or fixtures.

## Vendor lists outside the adapter section (update these when adding a vendor)

`ADAPTERS` order sets display/discovery order and help listings (help text is built from it). Tests carry their own
explicit lists: the source-guard regex in `tests/adapters.test.js` (add the new id) and the vendor loops in
`tests/golden.test.js` (add the vendor to the spawn matrix only; never to the older per-vendor loops, which pin
existing entries). Prose vendor counts live in `README.md`, `docs/commands.md` (capability and mapping tables) and
the `install-hooks` instruction block (`instructionBlock` in `fleet`). `install.py` and release tooling have none.

## Commands

- Test: `npm test` (legacy checks + all `node --test` suites). Single file: `node --test tests/<file>.test.js`.
- Syntax: `npm run check`.
- Install locally: `python3 install.py --prefix ~/.local --force`.
- Release artifacts: `python3 tools/build_release.py` (writes `dist/`).
- Socket tests bind Unix sockets; inside a sandbox they fail with `EPERM` — run them outside it.
- After any change: `npm test && npm run check`, then confirm `golden.json` changed only for the vendor you touched:
  `git diff -- tests/fixtures/golden.json` in a git checkout. Without git, compare against an untouched copy of the
  file, key by key (JSON-parse both; every pre-existing key must be deep-equal).

## How changes ship

Ordinary source changes: edit, add tests and docs, add a `CHANGELOG.md` `Unreleased` line. Never hand-edit `dist/`.
Releases follow `RELEASING.md`: bump the version in `release.json` and `package.json` together (the build refuses a
mismatch), run `python3 tools/build_release.py`, verify `dist/SHA256SUMS`, and install the built ZIP into a temporary
`--prefix` before publishing. Archives use fixed timestamps and no owner names, so builds are reproducible.

## Agent context (this file)

Generated by the `agentsync` CLI from `.ai/src/` — edit `.ai/src/AGENTS.md` and `.ai/src/rules/*.md`,
then run `agentsync sync`. Do not edit `CLAUDE.md`, `AGENTS.md`, `.github/copilot-instructions.md` or the per-tool
rule copies directly; `agentsync check` fails if they drift from the source.
The engine is now named Exuno; `agentsync` remains the installed command alias. `.ai/exuno.yaml`
pins version 0.47.0. Run `agentsync doctor` to validate the project configuration.

## Gotchas

- Headless Claude with `--sandbox read-only` runs in plan mode and may write its answer to a plan file and return a
  pointer — ask for the full answer in the reply when that matters.
- Long workflows on a laptop: run under `caffeinate -i -s`; sleep freezes in-flight agents.
- `fleet stop` stops subagents, not workflow runs; stop the workflow process, then `fleet resume <run-id>`.
- Workflow scripts run as `new Function(agent, parallel, pipeline, log, args)` — no `require`/`fs`; pass data in `--args`.
- `child.on('error')` must fail the run, never exit the process (workflows host many children in one process).

## Where to look for X

| Task | Start here |
|---|---|
| Add a vendor | `docs/architecture.md` → "Adding a vendor"; copy the closest adapter (`COPILOT` for spawn-only, `OPENCODE` for full) |
| Add/adjust a version-gated behaviour | `docs/architecture.md` → "Adding a feature gate"; adapter `features` |
| Change how a flag maps for a vendor | that adapter's `steps`; pin it in `tests/golden.test.js` + `translation.test.js` |
| Parse a new output format | adapter `parser(vi)` (`{line}` or `{whole}`, optional `end(code, ctx)`); fixtures in `tests/fixtures/` |
| Messaging / wake behaviour | adapter `deliver`/`reachable`/`resolve`; core `cmdSend` |
| `--bg` steering | ACP transport section (`startAcpChild`, `acpClient`, `normalizeAcpUpdate`) + adapter `acp` |
| Workflows | `runWorkflow`, `agentRun`, `wfParallel`, `wfPipeline`; journal under `~/.fleet/wf-runs/<id>/` |
| Run records / status | `cmdBgRun`, `spawnForeground`, `readRun`, `cmdStatus` |
| Exit codes | `docs/commands.md` → "Exit codes" (3 = vendor can't do it, nothing was done) |


## Rules

The following rule files define project constraints. Read them before making changes:

- `adapter-contract.md` — Adapter Contract
- `change-checklist.md` — Change Checklist

Find all rules in `.ai/src/rules/`.
