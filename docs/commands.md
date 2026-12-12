# fleet

A **daemonless, zero-dependency CLI** that bridges your **Claude Code** and
**Codex** sessions on one machine, with **Copilot CLI** and **OpenCode** as additional vendors.
Claude, Codex and shared-service OpenCode sessions can message each other across vendors; all four vendors can be spawned.
Running Copilot and OpenCode agents started by fleet with `--bg` can also receive messages over ACP.

- **Zero third-party runtime dependencies.** Node stdlib only (`net`, `fs`, `child_process`, …), with a separate dashboard module. No dependency install is needed.
- **Daemonless.** Commands exit after their work; a detached writer lives for each background run.
  The only fleet listener is a per-run 0600 Unix socket owned by an ACP `--bg` writer,
  alive only while that run lives. Persistent state is files under `~/.fleet/`.
- **Local vendor integration.** It is a *client* of each vendor's own local machinery: Claude's per-session inbox
  socket, Codex's `codex queue` / `codex exec`, and Copilot's `copilot -p` or `copilot --acp`.
  OpenCode uses `opencode run --standalone --format json`, `opencode acp`, and `opencode api` for interactive delivery.

Install location: `~/.local/bin/fleet` (on `PATH`). Project source: `the installed fleet executable`.

---

## Concepts

- **Session** — a live, interactive Claude Code, Codex or shared-service OpenCode session you're working in. Addressed by a
  **name** in fleet's phonebook (`~/.fleet/registry.json`).
- **Subagent** — a one-shot agent you `spawn`. **Ephemeral by default in the foreground** (work
  and die, nothing retained after normal cleanup). Claude, Codex, Copilot 1.x and OpenCode stream progress;
  Copilot 0.0.x returns output at exit. Copilot and OpenCode ACP background runs accept messages while running.
  Its result can be routed back to a reachable Claude, Codex or shared-service OpenCode session.
- **Phonebook** — `~/.fleet/registry.json`: `name → { vendor, address }`. How `send` finds a target.
- **Delivery / wake** — a message to a Claude target is written to its inbox socket (wakes an idle
  session); to a Codex target via `codex queue` (enqueued for its next turn).

Delivery capabilities behind one `send`:

| Target vendor | How fleet reaches it | Wakes idle? | Mid-run message to a running one |
|---|---|---|---|
| Claude | inbox socket `$CLAUDE_CODE_MESSAGING_SOCKET` | yes (starts a new turn) | delivered between tool calls |
| Codex | `codex queue --thread <id>` | enqueued, read at next turn | **enqueue-for-next-turn, not interrupt** |
| Interactive Copilot session | none — Copilot CLI has no way to reach other sessions | — | refused (exit 3) |
| Copilot agent started by fleet `--bg` | per-run ACP socket | — | interrupts the current turn and steers; `--queue` holds until the turn ends |
| OpenCode agent started by fleet `--bg` | per-run ACP socket | — | interrupts the current turn and steers; `--queue` waits |
| Interactive OpenCode session on the shared service | `opencode api session.prompt` | yes | waits for its current turn |

`VENDOR_CAPS` exports each vendor's oldest-tested baseline. `fleet doctor` reports
capabilities after feature detection:

| Capability | Claude | Codex | Copilot | OpenCode |
|---|---|---|---|---|
| `spawn` (foreground / `--bg`) | yes | yes | yes | yes |
| `resume` / `clean` saved sessions | yes | yes | yes | yes |
| Workflow `agent()` | yes | yes | yes | yes |
| `joinLive` (`send`/`register`/`rename` to sessions fleet doesn't own) | yes | yes | refused (exit 3) | detected on 2.2.7 (`opencode.live`) |
| `steerOwned` (`send` to a running `--bg` agent) | yes (socket, when exposed) | yes (queue) | detected on 1.0.107 (`copilot.acp`) | detected on 2.2.7 (`opencode.acp`) |
| `liveProgress` | yes | yes | detected on 1.x; otherwise answer at exit | yes |
| `effort` (`--effort`) | detected | detected | detected on 1.x; otherwise refused (exit 3; workflow call throws) | detected; `run` needs model, ACP needs offered effort option |
| `context` (choose normal window) | yes | refused | detected on 1.x; otherwise refused | refused |
| `nativeEphemeral` | detected | detected | no — delete after the run | no — delete after the run |
| `sandbox` mechanism | `permission-mode` | `os-sandbox` | `tool-deny-list` | `agent-permissions` |

`liveMessaging` is a deprecated alias of `joinLive`, including after feature detection.
These are fleet's integration capabilities; messaging still depends on the installed CLI's
socket or queue support. Copilot runs appear in `status`, not in `list`; use their run handles for ACP delivery.

---

## Commands & every parameter

Global: `--help` prints usage. Any value flag given without a value errors. `--` ends option parsing
(everything after is positional — use it when a message starts with `--`).

### `fleet list`
Show registered sessions across vendors plus auto-discovered sessions (live Claude inbox
sockets; Codex sessions from `~/.codex/session_index.jsonl`).

Claude inbox discovery scans `<base>/cc-socks`, where `base` is `XDG_RUNTIME_DIR`,
then `CLAUDE_CODE_TMPDIR`, then `/tmp` (first nonempty value). It also scans
`/tmp/cc-socks-<uid>`, or `$PREFIX/tmp/cc-socks-<uid>` when both `TERMUX_VERSION`
and `PREFIX` are set, for Claude's fallback when the socket path exceeds 103 bytes.
`FLEET_SOCKET_DIR` overrides these with exactly that directory and its `-<uid>`
sibling. The uid directory is omitted when `process.getuid` is unavailable;
directories are de-duplicated and environment variables are read at discovery time.

| Flag | Type | Meaning |
|---|---|---|
| `--json` | bool | Emit the rows as JSON instead of the colored table. |
| `--registered-only` | bool | Only phonebook entries; skip auto-discovery. |

Status markers: `● live` (Claude socket present), `· known` (Codex session, reachable by id),
`○ dead` (registered but address gone).
Registered OpenCode sessions are `known` when the shared service is running, `dead` otherwise.
Fleet checks the service pid, not each session. OpenCode sessions are registered by the plugin,
`register` or `rename`; fleet does not scan `opencode session list`.

### `fleet register`
Manually add a session to the phonebook. (Usually unnecessary — see `install-hooks` for
auto-registration; and Codex sessions are auto-discovered.)

`--vendor copilot` is refused with exit 3 because interactive Copilot sessions cannot be reached.
Use `fleet spawn copilot "<task>"` instead.

| Flag | Type | Meaning |
|---|---|---|
| `--vendor <claude\|codex\|opencode>` | value, **required** | Which vendor this session is. |
| `--name <n>` | value, **required** | Phonebook name. Must be one safe path segment: letters/digits/`_`/`-`/`.`, no `/`, no leading `.`, ≤128 chars. |
| `--session <id>` | value | The vendor session/thread id (Codex: the thread UUID). |
| `--socket <path>` | value | Claude inbox socket path (for delivery). |
| `--token <t>` | value | Claude messaging token (optional on macOS/Linux). |
| `--cwd <dir>` | value | Working directory to record. Defaults to the current dir. |
| `--pid <n>` | value | Process id to record (optional). |

For OpenCode, pass a valid `ses_` id on the shared background service:
`fleet register --vendor opencode --name my-session --session <ses_…>`.
Private `--standalone` sessions and fleet-run agents cannot receive shared-service messages.

### `fleet rename <new-name>`
Alias **the current session** to a new phonebook name immediately — no restart. Run it from the
session's own terminal (via Bash). It self-identifies from the env the host exports (Claude: session
id + inbox socket/token; Codex: pass `--session <thread-id>`; OpenCode: `OPENCODE_SESSION_ID`), re-registers under the new name, and
drops the old (e.g. id-derived) entry so there's no duplicate. Use this for the common habit of
naming a session *after* launching it: a mid-session `/rename` otherwise only reaches the phonebook on
the next resume, but `fleet rename <same-name>` applies it now.

| Param | Type | Meaning |
|---|---|---|
| `<new-name>` | positional, **required** | New phonebook name (same name rules as `register`). |
| `--session <id>` | value | Codex thread id, when renaming a Codex session (Claude self-identifies from env). |

Note: naming is **only** about being a `send` target. Spawning (`fleet spawn …`) never depends on
your session being named — you can spawn the instant a session launches, named or not.
Copilot cannot be renamed into a message target; `--vendor copilot` gets the same exit-3 refusal as
`register`, even inside a Claude session. Use a spawn's `--name` to name its run instead.
OpenCode shell tools can run `fleet rename <name>` with their inherited `OPENCODE_SESSION_ID`,
or pass `--vendor opencode --session <ses_…>` explicitly. Self-renaming inside a fleet-run
private server is refused (exit 1); message its ACP background run through its fleet handle.

### `fleet send <name> "<message>" [--from <me>] [--queue]`
Deliver a message to a live session or running ACP background agent. `<name>` and the message are
positional; the message may also be given with `--message`. A Claude target wakes and reads it;
a Codex target gets it enqueued. An ACP target is interrupted and steered by default.

| Param | Type | Meaning |
|---|---|---|
| `<name>` | positional, **required** | Target session (phonebook name, exact Codex session name/id, or raw OpenCode `ses_` id), or an ACP background run handle. |
| `"<message>"` | positional | The message text (everything after the name). Or use `--message`. |
| `--message <text>` | value | The message, if not given positionally. |
| `--from <me>` | value | Your own session name, shown to the recipient as the sender. |
| `--queue` | bool | For a running ACP background agent: hold the message until its current turn ends. Other session targets error (exit 1). |

If live delivery to a session fails, the message is written to the recipient's **pull-mode inbox**
(`~/.fleet/inbox/<name>.jsonl`) and surfaced by `fleet inbox`.

**OpenCode interactive sessions.** The shared background service must already be running.
Fleet checks `service.json` and its pid, then calls `opencode api session.get` and `session.prompt`.
Fleet always sends `delivery: "queue"`: it wakes an idle session; a busy one reads it when its
current turn ends (same as Claude/Codex). Authentication stays with `opencode api`; fleet retains only
the service url/pid. Private `--standalone` sessions and fleet-run sessions cannot be reached here;
a running fleet ACP agent can be messaged by its handle. Missing service/session and authentication
failures exit 2 and queue to the inbox. `FLEET_FEATURES=opencode.live=off` refuses live messaging
and registration with exit 3. Live `--queue` is refused, just as for Claude/Codex; success uses
the same delivery message as other live vendors.

**ACP background agents.** Fleet-owned Copilot and OpenCode agents accept messages only while running a task started with
`fleet spawn <vendor> --bg`, with `copilot.acp` enabled (detected on 1.0.107) or `opencode.acp`
enabled (detected on 2.2.7). Default delivery
cancels the current turn, waits for its response (up to 10 seconds), then sends a new prompt.
When cancellation is confirmed, the agent is told its previous turn was interrupted and to
finish the original task unless the message changes it. `--queue` sends no cancel: it waits
for the turn to end. Messages still queued when you stop the run are discarded.

Before startup completes, default delivery appends the message to the first prompt and replies
`idle`. This is a short startup window, not a steady idle state. Success output (exit 0) is:

```text
✓ delivered to [h·copilot]
✓ delivered to [h·copilot] (interrupted the current turn)
✓ delivered to [h·copilot] (queued: it will be read when the current turn ends)
```

The run ends when a turn ends with no steering or queued messages left. Sending after it ends
is refused (exit 3), for example:

```text
fleet: can't message 'h': it is no longer running (done). Nothing was sent.
  Instead: start a new agent with the message as its task:
    fleet spawn copilot "<message>"
```

A resumable run instead suggests `fleet resume h "<message>"`, keeping prior work.
If the socket could not be created, fleet reports `has no message endpoint (<error>). Nothing
was sent.` (exit 3), and suggests `fleet stop h && fleet resume h "<message>"`.
A timeout or other socket error reports
`fleet: delivery to 'h' is unconfirmed (<msg>); check: fleet status h` (exit 1).
A rejected request reports `fleet: 'h' rejected the message (bad-request)` (exit 1).
ACP run handles have no pull-mode inbox fallback. Delivery uses the run log, so changing
`FLEET_FEATURES` later does not make an already-running ACP run unreachable.

**Other Copilot targets.** Interactive sessions and finished non-ACP runs are refused (exit 3):

```text
fleet: can't message 'cp': fleet can deliver to a Copilot agent only while it runs a task started with `fleet spawn copilot --bg` (copilot >= 1.0.107); Copilot CLI has no way to reach other Copilot sessions. Nothing was sent.
  Instead: start a Copilot agent with the message as its task:
    fleet spawn copilot "<message>"
```

Running non-ACP Copilot handles retain the mid-run refusal and suggest
`fleet stop <handle> && fleet resume <handle> "<message>"`. Nothing is sent or queued to an inbox.

### `fleet spawn <claude|codex|copilot|opencode> "<task>"`
Run a one-shot **subagent** of any supported vendor (the target is the explicit first argument,
independent of who calls). Streams normalized, vendor-tagged events for Claude/Codex and
Copilot 1.x and OpenCode; Copilot 0.0.x's answer appears when the run finishes.

If the vendor CLI cannot start, only that run fails. A missing executable reports
``<displayName> isn't installed (`<bin>` not found on PATH)``; other startup errors report
`<bin> failed to start: <message>`. Foreground spawn and `resume --fg` print the reason
with a `fleet: ` prefix and exit 1. Background and `--persist keep` runs finish as
`failed`; `fleet status <handle>` shows the reason. Without a recorded session id,
the run cannot be resumed and shows no resume hint. Commands that do not need a
vendor CLI stay silent about missing executables; `doctor` still reports availability.

| Param | Type | Meaning |
|---|---|---|
| `<claude\|codex\|copilot\|opencode>` | positional, **required** | Which vendor to spawn. |
| `"<task>"` | positional | The task prompt (everything after the vendor). Or use `--task`. |
| `--task <text>` | value | The task, if not given positionally. |
| `--name <n>` | value | Handle for this subagent (used by `status`/`stop`/`resume`/`clean`, and as the sender name). Default `<vendor>-spawn`, or `<vendor>-spawn-2`, `-3`, … when that handle is taken. Same name rules as `register`. An explicit `--name` that is still running, or still owns a saved vendor session, is refused (`fleet stop` / `fleet clean` it first), so a new run never orphans an old run's session. |
| `--model <m>` | value | Vendor model id, passed through without a model list. Claude `opus`/`sonnet` aliases gain `[1m]` under long context; `default` strips a trailing `[1m]`. Other ids are unchanged under long context. No model means no model flag. Vendor validation is the authority. |
| `--effort <level>` | value | Reasoning effort, forwarded verbatim via the detected vendor setting. Copilot uses `--reasoning-effort` on 1.x and refuses on old/missing CLIs. Vendor validation decides supported values/models. |
| `--context <long\|default>` | value | Default `long`: ask for 1M where fleet can choose it; silently do nothing where it cannot. Explicit `default` asks for the normal window and is refused (exit 3) where unsupported. Other values error (exit 1). |
| `--cwd <dir>` | value | Working directory for the subagent. Copilot uses child cwd. OpenCode uses child cwd plus `PWD` for a fresh session; resume uses the stored location. Neither has a run cwd flag. |
| `--sandbox <read-only\|workspace-write>` | value | Requests the vendor's restrictive mode by default; invalid values are rejected. Claude maps to `--permission-mode plan`/`auto` (`acceptEdits` when `claude.auto-mode` is off); Codex to `-s read-only`/`--approve-for-me` (`-s workspace-write` when `codex.approve-for-me` is off). Copilot read-only adds `--deny-tool shell --deny-tool write --disable-builtin-mcps`; workspace-write adds no denials to `--allow-all-tools`. See the guarantees below. |
| `--from <me>` | value | Your session name; the subagent's final result is delivered back to you as a message when it finishes. |
| `--bg` | bool | Run detached in the background: returns immediately, progress captured for `fleet status`, result routed back via `--from`. |
| `--persist <ephemeral\|auto\|keep>` | value | Session lifetime — see below. Default `ephemeral` for a foreground spawn, `auto` for `--bg`. |
| `--keep` | bool | Shorthand for `--persist keep`. |
| `--mcp <a,b\|none>` | value | Start the worker with **only** these MCP servers; `none` means no servers. Names must be in the `--mcp-config` file, or in the vendor's own MCP config (`fleet mcp list` shows them; an unknown name exits 1 and names the server). Without `--mcp` and `--mcp-config` the vendor loads its MCP servers as usual. See "MCP servers" below. |
| `--mcp-config <file>` | value | JSON file of server definitions, `{"mcpServers": {"<name>": {...}}}`, that you supply. When given, it is the list fleet chooses from, instead of the vendor's own config. Without `--mcp`, every server in the file is selected. A missing or malformed file exits 1. |

**Modes.** Default = **foreground**: supported streams appear live in your terminal; Copilot 0.0.x prints its
answer at exit. `--bg` = **background**: detaches, prints a handle, keeps running; watch with
`fleet status`.

Copilot `--bg` uses `copilot --acp --allow-all-tools` when `copilot.acp` is enabled,
reusing the model, effort, context and writable-option translations. Foreground spawns and
workflow `agent()` calls keep the `-p` path. With the gate off, background runs also use `-p`.

Workspace-write auto-approves where the vendor can. Claude `auto` mode lets a classifier approve tool calls
(including shell) that a headless `acceptEdits` run would deny; it is not a sandbox. Codex `--approve-for-me` keeps
the workspace-write OS sandbox and routes escalation requests through Codex's automatic reviewer. Neither is used for
read-only. Turn them off with `FLEET_FEATURES=claude.auto-mode=off` / `codex.approve-for-me=off`.

Copilot read-only is a **tool deny list, not an OS sandbox**. It disables shell and file-write
tools and built-in MCP servers; MCP servers you configured yourself stay available. It also blocks
read-only shell commands. Copilot workspace-write adds no restrictions beyond `--allow-all-tools`.
For opencode, `--sandbox read-only` runs a fleet-defined OpenCode agent
(`fleet-read-only`) that allows only the read, glob and grep tools and denies `.env` reads. It is an OpenCode
permission policy, not an OS sandbox: OpenCode plugins and managed policies on your machine can change tool rules.
`--sandbox workspace-write` uses OpenCode's built-in `build` agent with `--auto`, which auto-approves every permission
that isn't explicitly denied; shell commands can write anywhere your user can.

For OpenCode foreground, workflow and ACP-disabled background runs, `--model` must be
`provider/model[#variant]` (bare model names exit 1).
`--effort` becomes `#variant` and needs an explicit `--model` (exit 3 without it);
using both a model's `#variant` and `--effort` exits 1. Variant names are passed through;
OpenCode rejects unknown models/variants at run time. `--context default` is refused (exit 3);
`long` is a no-op. Fleet merges only `agents['fleet-read-only']` into the user's
`OPENCODE_CONFIG_CONTENT`, preserving other keys and agents. Non-JSON config refuses read-only runs (exit 1).
OpenCode's context limit comes from `limit.context` in its provider/model configuration;
fleet cannot select a window for one run. Drop `--context`, or configure it in `opencode.json`.
OpenCode `--bg` agents use ACP (`opencode acp`, feature `opencode.acp`, version ≥ 2.2.7).
`fleet send <handle>` interrupts the current turn and re-prompts with the message; `--queue`
waits for the turn to end. Models and effort are checked against the session's offered options,
with model → effort → mode applied before the first prompt. `--model provider/model#high`
selects the model and effort separately; an explicit `--effort` takes precedence. An unavailable
setting fails startup (exit 1 in the worker) without sending a prompt, retaining its id under auto/keep.
Read-only selects the primary `fleet-read-only` agent and rejects permission requests; writable
selects `build` and approves asks once. ACP cost is the **session cost so far**.
Interactive OpenCode send/register/rename use the shared background service (see `send` and `install-hooks`).

#### MCP servers (`--mcp`, `--mcp-config`)

`--mcp a,b` picks servers by name; `--mcp none` picks none. Without a file, the names are the vendor's own
servers (`fleet mcp list` prints them). `--mcp-config <file>` replaces that catalog with your file:
`--mcp a,b` then picks from the file, and `--mcp-config` alone picks all of it.
The selection is saved with the run, so `fleet resume` uses it again. On `resume`, `--mcp` replaces
the saved names and `--mcp-config` replaces the saved file; each one you leave out keeps its saved value
(so `--mcp-config <new>` alone still uses the saved `--mcp` names). Workflows take `agent(prompt, {mcp: ['a', 'b'], mcpConfig: '<path>'})`
(`mcp: []` = none).

- **Claude** gets `--strict-mcp-config --mcp-config=<json>` with only the chosen definitions (or
  `--mcp-config=<file>` when all of the file is selected). Without a file, fleet takes the definitions from
  `~/.claude.json` (`mcpServers`, the user servers): Claude has no per-run switch for them, so they have to be
  handed back. Plugin and project `.mcp.json` servers aren't in that list. The definitions travel in the worker's
  argv, as with an inline file selection. Strict mode ignores every other MCP source;
  managed policy still applies. The joined `=` form matters: Claude's `--mcp-config` takes several
  values, so a separate value argument would swallow the next argument.
- **Codex** keeps its own definitions, so fleet asks Codex which servers it defines (`codex mcp list
  --json`, in the run's directory) and passes `-c mcp_servers.<name>.enabled=true` for each chosen one
  and `=false` for every other one Codex defines. It never passes `-c` for a name Codex doesn't define
  (Codex fails the whole run on such a name). A name you chose with `--mcp` that Codex doesn't define
  exits 1 and names it; with `--mcp-config` alone, file servers Codex lacks are skipped. Codex holds its
  own definitions, so `--mcp a,b` and `--mcp none` need no file. If `codex mcp list --json` fails, the spawn fails (exit 1) and nothing starts.
- **Copilot** has no strict mode: it loads its user config (`~/.copilot/mcp-config.json`), a trusted
  workspace's `.mcp.json`, plugins and built-ins. So fleet asks Copilot which servers it has (`copilot mcp
  list --json`, in the run's directory) and passes `--disable-builtin-mcps`, the chosen file definitions
  through `--additional-mcp-config` (inline JSON, or `@<file>` when all of the file is selected),
  `--enable-mcp-server <name>` for each chosen server, and `--disable-mcp-server <name>` for every other
  server Copilot lists or the file names. Like Codex, Copilot holds its own definitions, so `--mcp a,b`
  can name its servers and `--mcp none` needs no file. A chosen name in neither Copilot's list nor the
  file exits 1. A file definition with the same name as a Copilot server replaces it for the run.
  Copilot's built-ins stay off (`--disable-builtin-mcps` wins over `--enable-mcp-server`), so choosing one
  is refused (exit 3). If `copilot mcp list --json` fails, the spawn fails (exit 1) and nothing starts.
  Verified live on Copilot 1.0.112; `--bg` (ACP) passes the same flags.
- **OpenCode** is refused (exit 3): fleet has no verified way to choose an OpenCode run's MCP servers.

For any vendor's background spawn or resume, fleet prints a note when it can tell `--from` cannot
receive pushes; the worker still starts, and `fleet status <handle>` lets you retrieve the result.

#### `fleet mcp list [--vendor <v>]`

Prints, per vendor, the server names `--mcp` accepts without a file: Claude's from `~/.claude.json`, Codex's from
`codex mcp list --json`, Copilot's from `copilot mcp list --json` (built-ins left out; fleet can't turn them on).
Names only, never definitions. Vendors without `--mcp` support say so. Exits 1 if a vendor's list fails.

#### Session lifetime (`--persist`)

| Mode | While running | If interrupted (auth error, network drop, crash, `fleet stop`) | After it finishes successfully |
|---|---|---|---|
| `ephemeral` | Claude/Codex: nothing saved when the native flag is detected; otherwise saved until cleanup. Copilot/OpenCode: saved until cleanup | cannot resume; sessions without native ephemeral support are deleted when fleet handles the end | nothing retained after cleanup |
| `auto` | saved | **resumable** with `fleet resume` | **deleted automatically** — gone from resume lists |
| `keep` | saved | resumable | kept until `fleet clean` (all four vendors) |

`auto` is the in-between: it keeps the session only while you might need it. It is the default for
`--bg` (a background run is the one most likely to be interrupted while you are not watching, and
mid-run messages to a Codex subagent need a saved session). For a foreground run you want to be able
to resume, add `--persist auto`.

How "deleted" works: Codex sessions are removed with Codex's own `codex delete --force <uuid>`.
Claude Code has no delete command, so fleet removes that session's transcript file
(`~/.claude/projects/<dir>/<uuid>.jsonl`, matched by exact UUID). A failed or interrupted run is never
deleted automatically in `auto` mode — that is the point.

Copilot always saves a session, so `ephemeral` means deleting it right after the run, whether the
run succeeded or failed. Deletion removes `session-state/<uuid>.jsonl` and/or `session-state/<uuid>/`
under `$XDG_STATE_HOME/.copilot` (else `~/.copilot`), matched by exact UUID. Fleet never touches
`session-store.db`. In ACP mode the agent chooses the id; fleet records it in a `session` event.
On the `-p` path, with the session-id feature enabled, fleet chooses a UUID up front and
passes `--session-id`. Otherwise the id comes from a private per-run `--log-dir`
(`$TMPDIR/fleet-copilot-*`, removed at exit).

OpenCode always saves sessions. New `ephemeral` and `auto` sessions use `--archived` to hide
them from the TUI and `-c` (they still appear in `opencode session list`). `keep` sessions remain
visible; resumes omit `--archived`. Fleet deletes sessions with
`opencode session delete --standalone <id>`: after every ephemeral run, after successful auto runs,
or on `fleet clean`. Failed/interrupted auto runs remain resumable. A `kill -9` can leave an archived orphan.
Fleet chooses a `ses_` id up front when supported and checks existence with
`opencode api --standalone session.get --param sessionID=<id>` before resuming.

Those archive and chosen-id rules describe the `run` path. ACP background sessions are not
archived, and their id comes from `session/new`. Deletion rules are identical. ACP resumes
use saved/explicit cwd, falling back to the run's recorded cwd, because `session/load` requires
the original directory.

| OpenCode lifetime | Creation (`run` / ACP) | Deletion |
|---|---|---|
| `ephemeral` | archived / not archived | after the run, success or failure |
| `auto` | archived / not archived | on success, otherwise on `fleet clean` |
| `keep` | visible / not archived | on `fleet clean` |

#### Parameter translation per vendor

Model and effort choices are validated by the vendor, without fleet model/effort lists.
OpenCode's `run` path additionally checks model-reference syntax and effort syntax before spawning.
Claude and Codex effort flags are refused (exit 3) when their gates are disabled.
Copilot behavior is selected from the installed CLI's help/version, not from a fleet option.
The 1.x cells below describe the `-p` path on 1.0.107 with its four gates enabled;
`copilot.acp` independently selects ACP for background runs.

| Fleet parameter | Claude | Codex | Copilot 1.x | Copilot 0.0.x | OpenCode 2.2.7 |
|---|---|---|---|---|---|
| `--model m` | `--model m` (alias context rule above) | `--model m` | `--model m` | `--model m` | `-m provider/model[#variant]` |
| `--effort v` | `--effort v`; refused if gate off | `--config model_reasoning_effort="v"`; refused if gate off | `--reasoning-effort v`; refused if gate off | refused | `-m model#v`; requires model; refused if gate off |
| `--context long` | `--model opus[1m]` / `--model sonnet[1m]` for those aliases; other ids unchanged; no model → no-op | user `model_context_window` config; no flag | `--context long_context` | silent no-op | silent no-op |
| `--context default` | strip trailing `[1m]` from model | refused | `--context default` | refused | refused |
| `--sandbox read-only` | `--permission-mode plan` | `-s read-only` | `--deny-tool shell --deny-tool write --disable-builtin-mcps` | `--deny-tool shell --deny-tool write --disable-builtin-mcps` | `--agent fleet-read-only` + merged config |
| `--sandbox workspace-write` | `--permission-mode auto`; `acceptEdits` if gate off | `--approve-for-me` (workspace-write sandbox + automatic approval review); `-s workspace-write` if gate off | no extra flags; head includes `--allow-all-tools` | no extra flags; head includes `--allow-all-tools` | `--agent build --auto` |
| `--persist ephemeral` | `--no-session-persistence` if detected; otherwise delete after run | `--ephemeral` if detected; otherwise delete after run | delete after run | delete after run | `--archived`, delete after run |
| `--persist auto` | save; delete on success | save; delete on success | save; delete on success | save; delete on success | `--archived`; delete on success |
| `--persist keep` | save until clean | save until clean | save until clean | save until clean | omit `--archived`; save until clean |
| resume | `--resume id` | positional `resume id` after exec flags, before `-` | `--session-id id` after existence guard | `--resume id` after existence guard | `-s id` after existence guard |
| `--cwd d` | child cwd | `-C d` | child cwd | child cwd | child cwd + `PWD=d` (fresh sessions) |
| `--mcp a,b` + `--mcp-config f` | `--strict-mcp-config --mcp-config=<json of a,b>` | `-c mcp_servers.a.enabled=true` … and `=false` for every other server `codex mcp list` reports; a chosen name Codex lacks exits 1 | `--disable-builtin-mcps --additional-mcp-config <json of a,b> --enable-mcp-server a …` and `--disable-mcp-server` for every other server in `f` or `copilot mcp list` | same as 1.x (unverified on 0.0.x) | refused |
| `--mcp-config f` alone | `--strict-mcp-config --mcp-config=f` | `enabled=true` for servers in both `f` and `codex mcp list`, `false` for the rest Codex defines | `--disable-builtin-mcps --additional-mcp-config @f`, `--enable-mcp-server` for each, `--disable-mcp-server` for the rest of `copilot mcp list` | same as 1.x (unverified on 0.0.x) | refused |
| `--mcp none` | `--strict-mcp-config --mcp-config={"mcpServers":{}}` | `enabled=false` for every server `codex mcp list` reports; no file needed | `--disable-builtin-mcps`, `--disable-mcp-server` for every server in `f` and `copilot mcp list`; no file needed | same as 1.x (unverified on 0.0.x) | refused |
| new session id | CLI chooses (declared `--session-id` gate is informational) | discovered from `thread.started` | fleet UUID via `--session-id` | discovered from `--log-dir` | fleet `ses_` id via `-s` |

Claude's head is `-p --output-format stream-json --verbose`; Codex's is
`exec --json --skip-git-repo-check`, with a final `-`. Both read the prompt from stdin.
On the foreground, workflow or gate-off background path, Copilot 1.0.107 uses
`-p <task> --allow-all-tools --no-color --output-format json`;
0.0.369 uses `-p <task> -s --allow-all-tools --no-color`. The legacy path adds a
temporary `--log-dir` and collects the answer at exit. JSON progress, session ids,
effort and context each have their own gate, so disabling one does not disable the others.
All Copilot paths set `COPILOT_AUTO_UPDATE=false` for child and detection commands.

The OpenCode column describes the `run` path with its gates enabled: foreground, workflow,
and background with `opencode.acp=off`. Its head is `run --standalone --format json`, with
the task on stdin. Fleet sets `OPENCODE_DISABLE_AUTOUPDATE=1`, `FLEET_OPENCODE_OWNED=1`
and an absolute `PWD`, overriding a stale inherited directory. `--standalone` applies the
child's config/environment instead of reusing the shared service. Sessions still use the shared database.
With ACP enabled, the argv is only `acp`: model, effort and mode go over the wire, the server
chooses the id, and no archive flag is applied. ACP can select effort on the session's default
model if that model offers it; invalid or unavailable settings fail startup before prompting.

#### Version compatibility

| Vendor | Tested minimum | Tested maximum |
|---|---|---|
| Claude | 2.1.311 | 2.1.311 |
| Codex | 0.166.0 | 0.166.0 |
| Copilot | 0.0.369 (plain text) | 1.0.107 (JSON) |
| OpenCode | 2.2.7 | 2.2.7 |

These are the adapter registry's tested ranges. They do not establish support for every
intermediate release or every flag combination; fleet resolves the features of your installed CLI.

Fleet detects features once per process: `FLEET_FEATURES` override → help probe → version fallback
when help is unavailable or no reliable probe exists. Probes are the authority. Missing CLIs use
the oldest tested baseline with source `missing`; detection never throws. An unparsable installed
version enables features that fall back to version detection and reports `unrecognized-version`.
The registry's `since` versions mean **verified at**, not bisected minimums.

| Feature id | Since (also `verified`) | How detected without an override |
|---|---|---|
| `claude.stream-json` | 2.1.311 | `stream-json` in `claude --help` |
| `claude.effort` | 2.1.311 | `--effort` in `claude --help` |
| `claude.session-id` | 2.1.311 | `--session-id` in `claude --help` |
| `claude.no-session-persistence` | 2.1.311 | `--no-session-persistence` in `claude --help` |
| `claude.auto-mode` | 2.1.311 | `"auto"` among the `--permission-mode` choices in `claude --help`; workspace-write uses `auto` instead of `acceptEdits` |
| `codex.exec-json` | 0.166.0 | `--json` in `codex exec --help` |
| `codex.ephemeral` | 0.166.0 | `--ephemeral` in `codex exec --help` |
| `codex.resume` | 0.166.0 | Installed version ≥ `since` |
| `codex.reasoning-effort` | 0.166.0 | Installed version ≥ `since` (config key, no help probe) |
| `codex.approve-for-me` | 0.169.0 | `--approve-for-me` in `codex exec --help`; workspace-write uses it instead of `-s workspace-write` |
| `copilot.json-stream` | 1.0.107 | `--output-format` in `copilot --help` |
| `copilot.session-id` | 1.0.107 | `--session-id` in `copilot --help` |
| `copilot.reasoning-effort` | 1.0.107 | `--reasoning-effort` in `copilot --help` |
| `copilot.context` | 1.0.107 | `--context` in `copilot --help` |
| `copilot.acp` | 1.0.107 | `--acp` in `copilot --help`; enables `steerOwned` |
| `opencode.run-json` | 2.2.7 | `choices: default, json` in `opencode run --help` |
| `opencode.standalone` | 2.2.7 | `--standalone` in `opencode run --help` |
| `opencode.session-create` | 2.2.7 | `or to create if it does not exist` in `opencode run --help` |
| `opencode.model-variant` | 2.2.7 | `provider/model#variant` in `opencode run --help`; enables effort |
| `opencode.archived` | 2.2.7 | `--archived` in `opencode run --help` |
| `opencode.auto` | 2.2.7 | `--auto` in `opencode run --help` |
| `opencode.acp` | 2.2.7 | version gate; enables background ACP steering (run help does not list ACP) |
| `opencode.live` | 2.2.7 | version gate; enables send/register for shared-service interactive sessions |

If help cannot be read, even a feature with a probe falls back to the version comparison.
`claude.stream-json`, `claude.session-id`, `codex.exec-json` and `codex.resume` are
informational gates: doctor reports them, but disabling them does not change argv.

Overrides accept comma-separated declared ids and `on|off`; invalid/unknown entries are ignored
and reported by doctor. Entries are trimmed; values must be lowercase `on` or `off`.
Syntax: `FLEET_FEATURES=<id>=on|off[,...]`. For example:

```sh
FLEET_FEATURES=copilot.json-stream=off fleet spawn copilot "Review the diff"
FLEET_FEATURES=copilot.context=on,copilot.reasoning-effort=off fleet doctor
FLEET_FEATURES=copilot.acp=off fleet spawn copilot "Review the diff" --bg
```

Turning `copilot.acp` off restores the `-p` background path: no ACP metadata or socket,
and no mid-run Copilot messaging. The detached writer inherits the override.
Forcing `copilot.acp=on` against an old CLI makes `copilot --acp` fail; the run reports
`ACP startup failed: agent exited N` and has no saved session to resume.

Turning `opencode.acp` off restores the JSON `run` background path and refuses mid-run
steering (exit 3); stop and resume the handle with the extra instruction instead.
Turning `opencode.live` off refuses shared-service send/register/rename (exit 3).
`opencode.model-variant` gates `--effort`; archive, auto-approval, standalone and chosen-id
flags each have their own gate. Do not force unverified features on to obtain a sandbox guarantee.

Spawn/resume/workflow agents print a one-line dim warning once per vendor per process only when
the installed version exceeds the tested maximum. It never blocks execution:
`fleet: copilot 1.1.0 is newer than fleet has tested (1.0.107); if something breaks, see fleet doctor / FLEET_FEATURES`.
List/send/status never probe.

Doctor's `older-than-tested` status means the CLI is below the registered minimum;
`unrecognized-version` means version parsing failed. Neither produces the newer-version warning.
A missing CLI uses baseline features for reporting; a spawn still needs an executable on PATH.

Doctor lists each feature's `id`, `enabled`, `source` (`override|probe|version|missing`), `since`
and `verified`. Gated refusals exit 3 and print `fleet: <requirement>` followed by an indented
hint. For example:

```text
fleet: --effort needs copilot >= 1.0.107 (installed: 0.0.369). Update with: copilot update
  Or drop --effort.
```

Missing binaries get an install hint. An override refusal names the exact `id=off` entry
and asks you to remove it or drop the flag. When help omits a flag on a version at or above
`since`, the refusal says `whose --help does not list it` and suggests forcing the gate with
`FLEET_FEATURES=<id>=on` if the flag works. Codex's `--context default` refusal explains
that `model_context_window` in `~/.codex/config.toml` controls its window; drop `--context`
or change that config setting.

When a vendor ships a changed flag or output format, follow
[Adding a feature gate](architecture.md#adding-a-feature-gate): declare the checked version
and probe, use `vi.on(id)` in the adapter, test both paths and overrides, then update the
tested maximum and tables here.

### `fleet status [<handle>|<run-id>]`
Show a subagent run's progress (reads its run log `~/.fleet/runs/<handle>.jsonl`). With no handle,
lists all runs with their state, mode, and a resume hint where one applies. A run appears here if it
was `--bg`, or a foreground run with `--persist auto|keep`; ephemeral foreground runs leave no record.

| Param | Type | Meaning |
|---|---|---|
| `<handle>` | positional | The subagent handle (its `--name`). Omit to list all runs. |
| `--full` | bool | Show the full event trail (default shows the last ~12). |
| `--json` | bool | Emit the raw run records as JSON. |

States: `● running` · `● done` · `● failed` · `● stopped` · `● interrupted` (no end record and its
process is gone — it was killed from outside). For a resumable run it prints
`↻ resumable — continue with: fleet resume <handle>`.

Copilot 1.x streams assistant/tool events and reports premium requests as usage. Its chosen
session id is recorded at startup. Old Copilot runs show no progress events until they finish;
their background runs can show a `session` line when the id is discovered. A running handle
with `_meta.stream:false` (or an old Copilot record without that field) shows the dim note:
`(Copilot CLI reports no live progress; output appears when the run finishes)`.

For a running ACP handle with a socket, status adds:

```text
   (accepts messages: fleet send <h> "..." interrupts the current turn; --queue waits for it to end)
```


Workflow runs are listed too (`workflow auto`, `workflow legacy`, …). Given a **workflow run id**, it shows
the state, how many agents finished vs. started-but-unfinished, the last attempt's counts (run /
resumed / from saved results), and a resume hint if resumable.
### `fleet stop <handle>`
Stop a running background subagent. Sends `SIGTERM`; the subagent **reports whatever partial result it
has** (routed back via `--from`), marks the run `stopped`, and de-registers. This is *stop*, not
interrupt — the compute ends. With `auto`/`keep` the session is kept, so you can `fleet resume` it.
Copilot 0.0.x output is collected until exit, so fleet has no partial answer to report mid-run.
For ACP, the writer cancels the turn, waits up to 3 seconds for its response, then ends
the agent's stdin (SIGTERM after a further 2 seconds if needed). Queued messages are discarded.
The session is kept with `auto`/`keep`; `ephemeral` still deletes it.

| Param | Type | Meaning |
|---|---|---|
| `<handle>` | positional, **required** | The subagent to stop (or `--name`). |

### `fleet resume <handle>|<run-id> ["<extra instructions>"]`
Continue a `failed`, `stopped`, or `interrupted` run **in its saved session**, so the agent keeps
everything it already did. Claude is resumed with `--resume <id>`, Codex with `exec resume <id>`. The
same vendor, model, effort, context, sandbox, cwd and `--from` are reused. A background run resumes in the
background; a foreground run in the foreground. The run keeps its mode, so an `auto` run still
deletes its session once this attempt succeeds. Resume as many times as needed.

Copilot background resume uses ACP `session/load` with the saved id when `copilot.acp` is
enabled, preserving prior work and message delivery. Every ACP resume uses saved/explicit cwd,
then the run's recorded cwd, then the shell's cwd. Foreground resume (including `--fg`)
and gate-off background resume use `-p` with `--session-id <id>` when detected, otherwise `--resume <id>`.
Fleet first checks that its saved session still exists (either file or directory layout):
Copilot would silently start an empty session if it were gone. A missing session refuses with
exit 1 and suggests `fleet clean <handle> && fleet spawn copilot "<task>" --name <handle>`.

OpenCode resumes use ACP `session/load` for background runs when enabled, or `run -s <id>`
for foreground/`--fg` and gate-off background runs. Fleet checks existence first with the
standalone API so a deleted session cannot silently become an empty one. A missing session
exits 1 with a clean-and-spawn hint. ACP resume falls back to the recorded cwd unless saved/explicit cwd is available;
the `run` path uses the session's stored location. The sandbox agent is selected again on every attempt.

| Param | Type | Meaning |
|---|---|---|
| `<handle>` | positional, **required** | The run to continue. |
| `"<extra instructions>"` | positional | What to tell the agent on resume. Default: "You were interrupted before finishing. Continue the original task from where you left off and give your final answer." |
| `--model`, `--context`, `--sandbox`, `--from`, `--cwd` | value | Override the saved value for this attempt (same meanings as `spawn`). |
| `--mcp`, `--mcp-config` | value | Override the saved MCP names or file (same meanings as `spawn`); each one left out keeps its saved value. |
| `--effort <level>` | value | Override the saved reasoning effort. Refused when the feature is unavailable (exit 3). |
| `--fg` | bool | Resume in the foreground even if the original was `--bg`. |

Not resumable: a run that was `ephemeral` (no session retained for resume), one that already succeeded, or one
still running (`fleet stop` it first if you want to restart it).


Given a **workflow run id**, resume re-runs that workflow and skips agents that already finished — see
[Resuming a workflow](#resuming-a-workflow). Extra instructions and `--fg` don't apply to workflows.
### `fleet clean <handle|run-id>... | --all`
Close runs you are done with. Removes fleet's run log and, if a vendor session is still saved
(`keep`, or an interrupted/failed/stopped run you have decided not to resume), deletes that session
too, so nothing is left in `codex resume` / `claude --resume`. Never touches a running subagent.
Persisted Copilot runs are supported too: fleet deletes the saved session file and/or directory described
under [Session lifetime](#session-lifetime---persist), then removes the run log. It never edits
Copilot's `session-store.db`.
For OpenCode, fleet calls `opencode session delete --standalone <id>` before removing the run log.

| Param | Type | Meaning |
|---|---|---|
| `<handle>...` | positional | One or more runs to clean. |
| `--all` | bool | Clean every run that is not running. |


Given a **workflow run id**, it deletes the run directory and any agent sessions the run still has saved.
`--all` includes workflow runs.
### `fleet workflow <script.js>`
Deterministic multi-subagent orchestration — **mixed vendor**. Runs a user JS script with four
primitives injected; each `agent()` call is independently pinned to Claude, Codex, Copilot or OpenCode, so one workflow
can fan a task across vendors (e.g. Claude drafts, GPT critiques, a third agent synthesizes). Zero-dep:
the script runs in an async-function wrapper (no `vm`, no deps). Agents are read-only by default;
the workflow's default `auto` mode keeps their sessions while unfinished. With workflow
`--persist ephemeral`, Copilot and OpenCode sessions are deleted after each call.

| Param | Type | Meaning |
|---|---|---|
| `<script.js>` | positional, **required** | Path to the workflow script. |
| `--args <json>` | value | JSON passed to the script as the `args` global. |
| `--cap <n>` | value | Max concurrent subagents (default 6). |
| `--name <run-id>` | value | The run id (used by `status`/`resume`/`clean`). Default: `<script name>-<timestamp>`. Reusing an id that already exists is refused — resume or clean it instead. |
| `--persist <auto\|keep\|ephemeral>` | value | Default `auto` — see "Resuming a workflow" below. `--no-log` is a synonym for `ephemeral`. |

**Injected primitives:**

- `agent(prompt, {vendor, model, effort, context, label})` → `Promise<string|null>`. `vendor` is `'claude'`,
  `'codex'` (default), `'copilot'` or `'opencode'`. Resolves to the subagent's final text, or `null` on failure.
  Unsupported effort or explicit default context fails that call with the gated refusal. Invalid
  context throws without exiting the workflow process. An unknown vendor
  throws instead of silently running Codex.
- `parallel([() => agent(...), ...])` → `Promise<any[]>`. Runs thunks concurrently (capped), awaits all.
  A failing thunk resolves to `null` (never rejects the batch) — `.filter(Boolean)` the results.
  **Note:** `parallel` is a barrier — it waits for the slowest thunk. A high-effort frontier-model
  agent can take minutes, so the whole stage is gated on it. That is correct, not a hang.
- `pipeline(items, stage1, stage2, ...)` → `Promise<any[]>`. Each item flows through all stages
  independently (no barrier between stages); a throwing stage drops that item to `null`.
- `log(msg)` → prints a progress line to stderr (and into the run log). `args` → the `--args` JSON.
- The script's `return` value is the workflow output (printed as JSON, or text if a string).

Every `agent(prompt, options)` option:

| Option | Meaning |
|---|---|
| `vendor` | `'claude'`, `'codex'` (default), `'copilot'` or `'opencode'`. Unknown vendors throw. |
| `model` | Passed through to the vendor, as with spawn's `--model`. |
| `effort` | Forwarded verbatim using the detected vendor setting; unavailable settings throw before spawning, including Copilot 0.0.x or a disabled gate. |
| `context` | `'long'` (default) asks for the 1M-token window where fleet can choose it; `'default'` asks for the normal window and throws where unsupported. Uses the same mappings as spawn's `--context`; other values throw. |
| `label` | Display name for this call; does not affect resume matching. |
| `sandbox` | `'read-only'` (default) or `'workspace-write'`. Uses the spawn permission mappings, including Copilot's tool-deny-list limits. |
| `cwd` | Working directory for this call, as with spawn's `--cwd`. |
| `mcp` | List of MCP server names, as with spawn's `--mcp` (`[]` = none). Unknown names throw. Part of the resume match. |
| `mcpConfig` | Path to the `{"mcpServers": {...}}` file, as with spawn's `--mcp-config`. A missing file throws; OpenCode throws the exit-3 refusal text. |

Unsupported effort, explicit default context and unknown vendors throw inside `agent()`; an uncaught error fails the
workflow with exit 1. `parallel()` catches it and returns `null` for that call.

If a vendor CLI is missing or cannot start, `agent()` prints the reason on stderr and
resolves to `null`. Other agents in `parallel()` continue, and the workflow returns
its output and exits according to its normal rules.

For example, `agent(prompt, {vendor: 'claude', model: 'sonnet', context: 'default'})`
requests the normal window. Omitting `context` is equivalent to `context: 'long'`.

For OpenCode, `agent(prompt, {vendor: 'opencode', model: 'provider/model', effort: 'high'})`
uses the JSON `run` path even inside a background workflow, with the same permission and
model-variant rules as a foreground spawn.

**It is ONE self-contained command — you do NOT need a Python/shell runner to launch it or capture
its output.** Every run is auto-logged to `~/.fleet/wf-runs/<run-id>/`:
- `meta.json` — script path, args, persist mode, timing, final status (`done`/`failed`).
- `events.jsonl` — every `log()` line and each agent start/resume/finish (vendor, label, success).
- `journal.jsonl` — while the run is unfinished: each agent call's session id and finished output.
- `output.json` — the script's return value.

#### Resuming a workflow

A workflow behaves like an `auto` agent: **its state is kept until it succeeds, then deleted.**

If the workflow dies (auth error, network drop, crash, terminal closed, `kill`), `fleet status` shows
it as `interrupted` (or `failed` if the script threw), and you continue it with:

```bash
fleet resume <run-id>
```

Resume re-runs the script from the top with the same saved `args`. Each `agent()` call checks the
journal and does one of three things:

| What the journal has for this call | What happens |
|---|---|
| finished, with output | returns the saved output instantly — no agent is spawned |
| started, with a session id, not finished | resumes that agent's session (it keeps its prior work) |
| nothing | spawns a fresh agent |

If a saved Copilot or OpenCode session is gone, that workflow call runs fresh with a note instead of attempting
to resume an empty session.

So a resume replays quickly to where the workflow died, then continues. On success the journal and
every agent session the run created are deleted; only `meta.json`, `events.jsonl` and `output.json`
stay. `fleet clean <run-id>` removes the run (and any agent sessions it still has) when you no longer
want it.

How a call is recognised on re-run: by a hash of its prompt, vendor, model, effort, sandbox, cwd and
non-default context. Omitted context and `long` preserve old journal keys; old calls resume with
long context (Copilot 1.x uses `long_context`, which may increase premium usage).
A counter separates identical calls. `label` does not affect it. So:
- If you **edit the script** between attempts, changed calls run fresh; unchanged ones still come from
  the journal. Useful for fixing one stage and re-running cheaply.
- Keep prompts deterministic. A prompt that includes `Date.now()` or a random value changes on every
  run and is never matched.

Each agent inside a durable workflow runs as an `auto` session (persisted while running, deleted when
it succeeds). With `--persist ephemeral`, no resume journal is saved and the run cannot be resumed;
Copilot and OpenCode still save vendor sessions temporarily and fleet deletes them after each call.

Runs created before resumable workflows existed show as `workflow legacy` in `fleet status` and cannot
be resumed — re-run them.

To watch a run live, `tail -f ~/.fleet/wf-runs/<id>/events.jsonl`. (A plain shell redirect also works
if you want raw stdout/stderr: `fleet workflow x.js > out.json 2> run.log` — but the run log already
captures this, so a wrapper script is never necessary.)

```js
// examples/mixed-review.wf.js — Claude + GPT answer in parallel, GPT synthesizes consensus
const answers = await parallel([
  () => agent(args.q, { vendor: 'claude', model: 'sonnet' }),
  () => agent(args.q, { vendor: 'codex' }),
]);
const consensus = await agent(`Reconcile: ${answers[0]} / ${answers[1]}`, { vendor: 'codex' });
return { claude: answers[0], gpt: answers[1], consensus };
```
```bash
fleet workflow examples/mixed-review.wf.js --args '{"q":"one word for the sky color?"}'
```

### `fleet inbox --name <self>`
Read messages queued for you when live delivery wasn't possible (`~/.fleet/inbox/<self>.jsonl`).

| Flag | Type | Meaning |
|---|---|---|
| `--name <self>` | value, **required** | Your own session name (whose inbox to read). Also accepts `--self`. |
| `--drain` | bool | Delete the inbox file after reading. |

### `fleet install-hooks`
Wire discovery so sessions auto-register and the models learn fleet exists. **Edits real config** —
run with `--dry-run` first. Claude's `settings.json` (JSON) is edited safely and merge-preserving;
Codex's `hooks.json` is merged safely, preserving unrelated hooks; an existing Fleet hook in JSON
or inline TOML is detected without adding a duplicate. Fleet never edits `config.toml`. Codex paths
respect `CODEX_HOME`, defaulting to `~/.codex`. Writes/updates a
marked block in `~/.claude/CLAUDE.md` and `~/.codex/AGENTS.md` (diff-only, idempotent).
For OpenCode, it writes `<config>/plugins/fleet-register/index.js` and upserts the managed block
in `<config>/AGENTS.md`. Config is `OPENCODE_CONFIG_DIR`, else
`<XDG_CONFIG_HOME or ~/.config>/opencode`. An existing foreign plugin is left untouched.

| Flag | Type | Meaning |
|---|---|---|
| `--bin <path>` | value | Path to the `fleet` binary to reference in hooks. Defaults to the running path. |
| `--dry-run` | bool | Show what would change; write nothing. |

**The SessionStart hook** (what it installs for Claude): one line, `fleet register-hook`. It runs
**once per session start and resume** — not per prompt, not continuously. It does a single local file
write (sub-10ms) recording the session's name + inbox address, then exits. It re-runs on resume
because a resumed session is a new process with a new socket. Without it, use `fleet register` manually.
Codex uses `fleet register-hook --vendor codex` on SessionStart. Restart or resume sessions after
installation so they load the refreshed instructions and hook configuration. Missing vendor CLIs
do not block installation or other vendors; installation can prepare their files in advance.

The OpenCode plugin asynchronously registers top-level sessions on creation or execution start,
once per id per plugin instance. Plugins load lazily per location, so a first session whose
creation event was missed registers when its first turn starts. Execution events check the
session's parent to exclude child agents; cwd comes from the event or the plugin's location.
After installing/updating, restart an existing service when idle with `opencode service stop`;
the next TUI starts it again. Private `--standalone` sessions are not registered. Resumed
sessions keep their registry entries and can also register on execution start if needed.
Re-running installation updates fleet's own plugin, and `--dry-run` writes nothing.

### `fleet doctor`
Print JSON with each vendor's raw executable `version`, or `available: false` when missing,
`installed` (parsed version or null), `tested` (`min`/`max`), `status`, resolved capabilities and
`features[]` (`id`, `enabled`, `source`, `since`, `verified`). Status is `ok`, `newer-than-tested`,
`older-than-tested`, `missing` or `unrecognized-version`. All vendors are included even if missing.
The JSON also includes `platform`, `node`, `dataDirectory`, `featureOverrides` (`applied`/`ignored`) and `notes`.
This command takes no parameters.

- `spawn`: fleet can start a one-shot worker.
- `resume`: fleet can continue a saved session.
- `joinLive`: fleet can deliver into sessions it does not own (also permits register/rename).
- `steerOwned`: fleet can deliver to a running `--bg` agent it owns (Claude when an inbox socket is exposed; Codex queue; Copilot/OpenCode ACP when enabled).
- `liveMessaging`: deprecated alias of `joinLive`, not a measure of ACP background steering.
- `liveProgress`: a headless worker streams progress while running.
- `effort`: the CLI has a reasoning-effort setting.
- `context`: fleet can choose the vendor's normal window (long is always best effort).
- `nativeEphemeral`: the CLI can run without saving a session; otherwise fleet deletes after the run.
- `sandbox`: the permission mechanism (`permission-mode`, `os-sandbox`, `tool-deny-list` or `agent-permissions`).

Doctor also explains Copilot's background messaging limits and tool-deny-list guarantees, and OpenCode's
private servers, session lifetimes and agent permission policies. Installed CLI
versions and feature sources show how fleet resolved compatibility; see
[Version compatibility](#version-compatibility).
OpenCode notes also explain the shared-service requirement, idle wake/busy queue delivery,
plugin location and first-turn recovery after lazy loading. ACP settings are applied before prompting;
its cost is the session total so far. Only OpenCode 2.2.7 has been verified.

### Internal (not for direct use)
- `fleet register-hook [--vendor <v>]` — invoked *by* a SessionStart hook; reads the hook's stdin JSON
  and self-registers. `--vendor` selects claude (default), codex or opencode (creation plugin).
- `fleet _bgrun …` — the detached writer process behind `--bg`. Not a user command.

---

## Files & state (all under `~/.fleet/`, mode 0700)

| Path | What |
|---|---|
| `registry.json` | The phonebook (`0600` — holds Claude tokens). |
| `inbox/<name>.jsonl` | Pull-mode fallback messages for a session. |
| `runs/<handle>.jsonl` | Subagent run logs (every `--bg` run, and foreground runs with `--persist auto\|keep`). Finished runs self-prune after 1h; resumable runs are kept until you `resume` or `clean` them. |
| `runs/<16hex>.sock` | Per-run ACP message endpoint (0600); name is the first 16 hex characters of SHA-256(handle). Exists only while the run lives; cleanup/reaping also remove stale sockets. |
| `wf-runs/<run-id>/` | Workflow runs: `meta.json`, `events.jsonl`, `output.json`, and `journal.jsonl` while unfinished. |

---

## Exit codes

- `0`: ok.
- `1`: error, including a missing saved Copilot or OpenCode session.
- `2`: live delivery failed; the message was queued to the pull-mode inbox.
- `3`: the vendor cannot do the requested operation; nothing was done.

---

## Examples

```bash
# See everything reachable
fleet list

# Message a live Codex session from Claude (or vice versa)
fleet send my-codex-session "The schema migration landed; rebase is safe." --from claude-main

# Spawn a GPT subagent, stream it live, get the result back
fleet spawn codex "Draft a 5-line Python stdin-reverser" --model your-model-id --effort high --from claude-main

# Spawn a Claude subagent on a specific model
fleet spawn claude "Review this diff for races" --model 'your-model-id' --effort max --from claude-main

# Background a long task, watch it, stop it early (keeps the partial)
fleet spawn codex "Audit the whole repo for N+1 queries, slowly" --bg --name audit --from claude-main
fleet status audit --full
fleet stop audit

# It got interrupted (auth expired, wifi dropped, laptop slept)? Continue where it left off
fleet status                      # shows: audit  ● interrupted  auto  ↻ fleet resume audit
fleet resume audit                # same session, all prior work kept
fleet resume audit "skip the tests folder this time"   # or steer it while resuming

# Make a foreground run resumable too
fleet spawn claude "Refactor the parser" --persist auto --name parser

# A long workflow died? Resume it — finished agents are not re-run
fleet workflow review.wf.js --name review
fleet status review               # review  ● interrupted  workflow auto  ↻ fleet resume review
fleet resume review

# Done with leftovers? Close them so they vanish from codex resume / claude --resume
fleet clean audit
fleet clean --all

# Let the models discover fleet (dry-run first!)
fleet install-hooks --dry-run
```

---

## Session naming

How a session gets its phonebook name (via the `register-hook` auto-registration):

1. **You named it explicitly** (`claude --name X`, or `/rename X`): fleet uses that name. (Claude
   exposes it as `CLAUDE_CODE_SESSION_NAME`; Codex has no equivalent env, so pass `--name` to
   `fleet register` if you want a Codex session's explicit name honored.)
2. **Otherwise, the folder name**: a session started in `~/projects/backend-api` registers as
   `backend-api`. A second session in the same folder gets `backend-api-2`, then `-3`, and so on.
   A new unnamed Claude session can replace a dead Claude entry in the same working directory whose socket is gone, checking the folder name first, then suffixes in order; live entries and other vendors' entries keep their names.
3. **Last resort**: when the folder name gives no valid name, a stable id-derived name,
   `<vendor>-<first 8 of session id>` (e.g. `claude-73c82c8c`).

OpenCode's creation plugin uses the directory basename when available, with numeric suffixes
for collisions. Its id-derived fallback uses the last eight alphanumerics of the `ses_` id,
avoiding the timestamp prefix shared by sessions created close together.

**Auto-assigned names are not captured.** Both Claude and Codex title a session *from its
conversation* (e.g. this session became `fleet-cli-broker`), but that happens **after** the session
starts — it does not exist when the `SessionStart` hook runs, so the phonebook can't use it. Identify
such sessions by their folder-based name + the `cwd` shown in `fleet list`, or alias one anytime with
`fleet register --name <friendly> --vendor <v> --session <id> …`.

Codex exception: because `fleet list` also reads `~/.codex/session_index.jsonl`, a Codex session's
auto-assigned `thread_name` **does** appear there once the session has titled itself — so Codex
auto-names surface in `fleet list` even though the hook couldn't capture them.

Renaming is clean: one session id maps to exactly one phonebook entry. If a session first registers
under its id-derived name and you later rename + resume it, the old entry is dropped automatically.

## Honest limits

- **ACP delivery interrupts by default.** It cancels and steers the current turn; it does not
  queue unless you add `--queue`. Codex queue delivery waits for a turn boundary. Claude delivery
  depends on the CLI exposing an inbox socket. A steer racing the end of a turn can report
  `interrupted the current turn` even if the turn just finished; the interruption note is omitted
  unless cancellation was confirmed (or the 10-second wait timed out).
- **The ACP socket has no token.** It is 0600 inside the 0700 runs directory; the directory is the
  access boundary because macOS may not enforce Unix socket file modes. There is no daemon or
  HTTP listener. If a long data-directory path prevents binding, the run continues without messaging.
- **Claude↔Claude** has a native mesh (`SendMessage`/`ListAgents`) that's richer than fleet; prefer it
  for same-vendor Claude messaging. fleet's unique value is the **cross-vendor** lane.
- **Models and supported effort values are pass-through**: a bad value is rejected by the vendor
  and surfaced via fleet's error path. Unavailable effort settings are refused up front.
- **Interactive Copilot sessions cannot be messaged or registered.** Only fleet-owned ACP background
  runs accept messages. On the `-p` path, live progress requires its JSON gate. Read-only is a tool deny list,
  not an OS sandbox; configured MCP servers remain available. A hard-killed Copilot run (`kill -9`)
  on the old log-discovery path may have no recorded session id if its log file had not appeared, preventing resume or session
  cleanup through fleet. The deny flags have not been checked live with `--acp`; fake tests check
  argv only, so they do not establish read-only restrictions in ACP mode. A crash before delete-after-run cleanup can leave an ephemeral session
  on disk; `session-store.db` rows are always left alone.
- **Custom providers / base-URLs** (self-hosted models, gateways) are not yet exposed as fleet flags.
- **OpenCode permissions are not an OS sandbox.** Plugins and managed policies can change tool
  rules; read-only external-directory/MCP denial is source-confirmed rather than live-probed.
  Workspace-write explicitly selects `build`, overriding the default agent. Concurrent private
  servers share SQLite; tested at 2.2.7 with up to 24 at once and no busy errors, higher
  concurrency is untested. Shared-service sends have a
  busy/idle race and an argv size limit; channel-suffixed service discovery files are not scanned.
- **Resume continues the conversation, not the process.** A resumed agent has its full transcript of
  what it said and did, but anything it was doing at the instant it died (a half-run command, an
  unsaved edit) is not replayed. It picks up from its last saved turn and redoes the rest.
- **Interruption is detected, not prevented.** fleet does not retry by itself: an auth error, network
  drop or crash ends the run, `fleet status` marks it `failed` or `interrupted`, and you choose when to
  `fleet resume` (for example after re-authenticating). There is no daemon watching to do it for you.
- **Workflow resume needs a deterministic script.** It matches calls by their prompt and options, so
  a prompt built from `Date.now()`/random values never matches, and calls whose order depends on
  timing are matched by occurrence count. A write agent (`workspace-write`) that died halfway leaves
  its edits half-done; resume does not undo them. Don't resume the same run id twice at once.

