# Architecture

`install-hooks` delegates configuration to each adapter. The Codex adapter respects `CODEX_HOME`,
merges registration into `hooks.json` without replacing unrelated hooks, and detects existing
registration in JSON or inline TOML to avoid duplicates. Invalid JSON is refused without overwriting
that file; `config.toml` is never edited. Managed global instruction blocks are updated independently
of the project instructions generated from `.ai/src/` by AgentSync/Exuno.

The executable routes CLI commands to session discovery/delivery, vendor
process execution, and durable workflow/run storage. ui.js is a pure terminal
renderer plus a read-only interactive driver. Vendor calls use argument arrays,
not shell command interpolation. UI text is stripped of terminal controls.

State and vendor integration are local. There is no daemon or HTTP listener; the only
fleet listener is a per-run Unix socket owned by an ACP `--bg` writer, alive only while
that run lives. No telemetry or mandatory third-party package exists. Session discovery and
cleanup depend on versioned vendor formats. Each vendor is an adapter inside the
marked vendor section of `fleet`. `ADAPTERS` defines display and discovery order;
`VENDOR_CAPS` is an exported view of the same capability objects. Core reads
capabilities through `capsOf(vendor)`, which overlays resolved features on the static row.
Doctor reports installed versions, tested ranges, feature sources and capabilities. A source
guard rejects quoted vendor ids outside the adapter section.

The Claude adapter's `claudeSocketDirs()` reads environment variables at each call.
It scans `(XDG_RUNTIME_DIR || CLAUDE_CODE_TMPDIR || '/tmp')/cc-socks`, followed by
`/tmp/cc-socks-<uid>` (or `$PREFIX/tmp/cc-socks-<uid>` when `TERMUX_VERSION` and
`PREFIX` are set). The latter covers Claude's fallback for socket paths longer
than 103 bytes. `FLEET_SOCKET_DIR` replaces both with `[dir, dir-<uid>]`.
The uid entry is omitted without `process.getuid`; duplicate directories are removed.
This discovery logic stays inside the adapter section.

Adapters own CLI translation, output parsing, session storage, messaging transport,
discovery, self-identification, hook setup and vendor-specific text. Core owns CLI
validation, session id checks (adapter `sessionIdPattern`, default UUID), persistence policy, message prefixes, process spawning,
registry/run/workflow storage, and rendering. The legacy `claudeSocket` and
`claudeToken` registry keys are opaque address/token fields to core; adapters
interpret them. Run `_meta.stream` records whether this run streams progress; old records
fall back to the adapter's static `liveProgress` value without probing.

## Adapter interface

Adapters and their helpers live between `// ===== vendor adapters: BEGIN =====`
and `// ===== vendor adapters: END =====`. `DEFAULT_VENDOR` is `codex` for builder
fallbacks and workflow defaults; `DEFAULT_SELF_VENDOR` is `claude` for hook registration
and unknown-vendor rename. `ADAPTERS` insertion order controls display and discovery.

The adapter contract has these members:

| Members | Responsibility |
| --- | --- |
| `id`, `displayName`, `color`, `caps` | Identity, tag color and capabilities, including `joinLive` and `steerOwned`; `liveMessaging` is a deprecated alias of `joinLive`. |
| `bin`, optional `env`, `versionArgs`, `helpArgs`, `parseVersion` | Worker binary, child/probe environment and detection arguments; `env` accepts an object or `(spec, vi) => object`; absent or empty inherits the environment. Default version parsing tolerates vendor prefixes and suffixes. |
| `testedVersions: {min, max}`, `features` | Verified range and declarative gates: `{id, since, verified, probe?, caps?, param?, fix?}`. |
| `prompt`, `head(task, vi)`, `steps`, optional `tail` | Translate normalized spawn options into argv. `head` returns a new array; each ordered step is `[key, (value, spec, vi) => argv]`. |
| `acp?: {feature?, head, steps, configure?, permission?}` | Opt into generic ACP background transport, optionally gated; reuse named adapter steps for argv translation, configure offered session options, and select permission outcomes. |
| `prepareRun(opts, vi)` | Optional per-run `{args, discover, cleanup, sessionId}` context. Arguments merge into options; discovery polls every 250 ms and at close/stop; cleanup runs once. |
| `check(spec)` | Optional preflight refusal `{head, hint, code?}` for spawn, resume and workflow; default refusal code is 3. |
| `mcp` step, `text.refusals.mcp` | Optional. `spec.mcp` is `null` (no `--mcp`/`--mcp-config`: the step never runs) or `{selected, servers, others, file, whole}`, parsed by core from the caller's file. An adapter without an `mcp` step (or an ACP run whose `acp.steps` lacks `'mcp'`) is refused with exit 3, using `text.refusals.mcp` when present. |
| `mcpOwnDefinitions` | Optional. The vendor holds MCP server definitions itself, so `--mcp <names>` needs no `--mcp-config`; `spec.mcp` then has the names and empty `servers`, and the adapter's `check` validates them. |
| `mcpDefinitions` | Optional. `() -> {from, servers}`: the vendor's own definitions, for a vendor that must be handed them back (Claude, from `~/.claude.json`). `--mcp <names>` then needs no file; `spec.mcp.servers` holds the chosen definitions. |
| `mcpNames` | Optional. `(cwd) -> [names]`: what `fleet mcp list` prints. Absent: the vendor is listed as not supported. |
| `sessionIdPattern`, `shortId(id, n)` | Optional session id validation pattern (default UUID) and short-name derivation (default leading alphanumerics). |
| `parser(vi)`, optional `cleanStderr` | Return `{line, end?}` for JSONL or `{whole}` for text at exit; `end(code, ctx)` runs after the trailing line and before cleanup. Produce the existing event union. |
| `deleteSession`, optional `sessionExists` | Delete a validated session id (adapter `sessionIdPattern`, default UUID); check for missing saved sessions before resume. |
| `deliver`, `reachable`, `resolve`, `recordStatus`, `address`, `discover`, `liveAddress`, `keptReachable` | Optional live transport, liveness, lookup, list rows and background registration. `deliver` exists exactly when `caps.joinLive` is true. ACP delivery is supplied by core. |
| `self` | Optional `nameEnv`, `detect(env)`, `fromEnv(opts, env)` and `fromHook(hook, env)` for rename and hook registration. |
| `installHooks(selfBin, block, dryRun)` | Optional hook/file setup returning `{done, manual}`; core prints all done bullets before manual sections. |
| `text` | Refusals, missing-session messages, progress notes, help bullets and doctor notes. |

The full interface below describes the contract, including optional members. It is
documentation, not an additional implementation:

```js
// Required identity and oldest-tested capabilities
// id must equal the ADAPTERS key and the vendor stored in records.
Adapter = {
  id: string,
  displayName: string,
  color: string,                       // ANSI SGR tag color
  caps: {
    spawn: boolean, resume: boolean, liveMessaging: boolean,
    joinLive: boolean, steerOwned: boolean, // liveMessaging aliases joinLive
    liveProgress: boolean, effort: boolean, nativeEphemeral: boolean,
    sandbox: string, context: boolean
  },
  keptReachable?: boolean,             // kept worker remains messageable after exit

  bin: string,
  env?: object | ((spec, vi) => object), // child/probe env; absent or empty inherits
  check?(spec): {head: string, hint?: string, code?: number} | null,
  sessionIdPattern?: RegExp,          // default UUID
  shortId?(id, n): string,            // default first n alphanumerics
  versionArgs?: string[],             // default ['--version']
  helpArgs?: string[],                // default ['--help']
  parseVersion?(text): string | null,  // normalized M.m.p; core default if absent
  testedVersions: {min: string, max: string},
  features: Feature[],

  prompt: 'stdin' | 'argv',
  head(task, vi): string[],            // new array on every call
  steps: Array<[key, (value, spec, vi) => string[]]>, // ordered argv translation
  tail?: string[],
  acp?: {
    feature?: string,                 // declared gate; absent means always enabled
    head(vi): string[],               // new argv array for ACP server mode
    steps: string[],                  // subset of existing ordered step keys
    configure?(spec, vi): Array<{configId, value, flag?}>, // ordered session settings
    permission?(options, spec): object // selected/cancelled permission outcome
  },
  prepareRun?(opts, vi): {
    args?: object,                    // merged into opts before translation
    discover?(): string | null,       // session id; polled every 250 ms and at close/stop
    cleanup?(): void,                 // once at close/stop; must not throw
    sessionId?: string                // announced immediately after spawn
  },
  parser(vi): {
    line(line, ctx): Event[],          // JSONL stream
    end?(code, ctx): Event[]           // finalize at exit, after trailing line
  } | {
    whole(stdout, code, ctx): Event[]  // accumulated stdout at exit
  },
  cleanStderr?(text): string,          // default: unchanged

  deleteSession(id): boolean,          // true iff something was removed
  sessionExists?(id): boolean,        // core guards resume when supplied
  deliver?(rec, payload): void | Promise<void>, // required iff joinLive is true
  reachable?(rec): boolean,           // default: true
  resolve?(target): object | null,    // exact unregistered name/id lookup
  recordStatus?(rec): {live: boolean | null, detail: string},
  reuseDeadNames?: boolean,           // opt into reusing provably dead same-vendor hook names
  address?(rec): string | null,       // dedup fallback after sessionId
  discover?(reg, seen): Row[],        // unregistered session rows; discovered: true
  liveAddress?(): (event) => {
    sessionId?: string, socket?: string, token?: string
  } | null,                          // created once before a background child starts

  self?: {
    nameEnv?: string,
    detect?(env): boolean,
    fromEnv(opts, env): {sessionId, ...fields},
    fromHook(hook, env): object | null // null skips registration quietly
  },
  installHooks?(selfBin, block, dryRun): {done: string[], manual?: string},
  text?: {
    refusals?: {kind: (ctx) => ({head, hint})},
    sessionGone?(id): string,
    noProgress?: string, help?: string[], doctor?: string[]
  }
}

Feature = {
  id: string,                         // unique '<adapter.id>.<name>'
  since: string, verified: string,    // M.m.p; checked version, not a bisected minimum
  probe?: RegExp,                     // tested against help stdout + stderr
  caps?: object,                      // capability overlay
  param?: '--effort' | '--context',
  fix?: string                        // upgrade command shown by a gated refusal
}

Event = {kind, vendor, name, model?, text?, tool?, ok?, usage?, costUsd?,
         finalText?, sessionId?}
ctx = {name, sessionId}               // a parser may update ctx.sessionId
```

The default `recordStatus` is `{live: rec.sessionId ? null : false,
detail: rec.sessionId || ''}`. A discovery row has `name`, `vendor`, `live`,
`detail`, `cwd` and `discovered: true`, with optional `updatedAt`.
`reuseDeadNames: true` lets automatic hook naming replace a same-vendor entry only when
`recordStatus(rec).live === false` proves the session is gone. It defaults to off. Only Claude
enables it: a missing socket means the session is gone; an unavailable shared service does not.
`liveAddress()` returns a callback; that callback returns an address object or `null`.
Core adds `[fleet message from X]` before `deliver` transports the payload.
Core validates session ids (adapter `sessionIdPattern`, default UUID) before deletion or an adapter's resume existence check.
Deleting an unknown vendor returns `false`.

The builder computes `writable`, `keep`, `persist` and `resume` from validated core options.
Its normalized `spec` is `{...opts, writable, keep, persist: persistMode(opts), resume: opts.resumeId,
context: contextOf(opts)}`, with per-run `args` already merged into `opts`.
`keep` is true for a saved persistence mode or any resume. `context` defaults to `long`.
It runs `writable` and `keep` steps even when false, and other steps only for truthy
values. Step order preserves vendor placement rules, including Codex's positional
resume after its exec flags. Effort and model ids pass through to vendor validation;
Claude's `opus`/`sonnet` aliases gain `[1m]` for long context, and `default` strips a
trailing `[1m]`. No model means no model flag. Codex long context uses user config;
`default` is refused. Copilot translates context when its gate is enabled.
The `vi` argument on head, steps, parsers and preparation carries detection.
An omitted `vi` in the builder uses the missing-CLI baseline without executing anything.
Adapters return values or throw `Error`; only the shared runner spawns workers, and core
owns exits/output. Adapters must not call `die`, `process.exit` or write to stdout/stderr.
Use module-top dependencies, not call-time `require`. Adapter side effects belong in
session deletion, delivery, per-run preparation/cleanup or hook installation.

## Version and feature resolution

`vendorInfo(id)` caches detection per vendor per process. It runs the version command,
then reads help only if an unoverridden feature has a probe (five-second timeout per command).
It combines stdout and stderr, including output from nonzero exits and timeouts. A non-timeout
spawn error on the version command is treated as missing; an empty timed-out version reports
`unrecognized-version`. Detection does not throw.

`detectVendor(adapter, probe, overrides)` is pure. It resolves each feature in this order:

1. A declared `FLEET_FEATURES` override supplies `on` or `off` (`source: 'override'`).
2. A missing CLI resolves as if `testedVersions.min` were installed (`source: 'missing'`).
3. If the feature has a probe and help was read, its regex decides (`source: 'probe'`),
   even when the parsed version is below `since`.
4. Otherwise, version ≥ `since` enables the feature (`source: 'version'`). An unparsable
   installed version enables this fallback and reports `unrecognized-version`.

`FLEET_FEATURES` entries apply only to declared ids; invalid/unknown entries are reported
as ignored. `since` values are verified-at baselines, not bisected minima.
`capsOf` never probes: it uses cached detection or the missing baseline. Enabled gates
merge their `caps`; disabled gates force their boolean cap keys to false. Detection runs
for spawn, resume, workflow agents, the background runner and doctor; list/send/status
stay probe-free. Refusals and once-per-vendor newer-than-tested warnings use the same `vi`.
After the overlays, `capsOf` re-derives `liveMessaging = joinLive`. `joinLive` means delivery
into sessions fleet does not own; `steerOwned` means delivery to fleet-owned background
agents. Claude has both (owned delivery needs an exposed inbox socket); Codex has both
through queue delivery. Copilot has `joinLive: false` and baseline `steerOwned: false`;
`copilot.acp` lifts only `steerOwned`.
OpenCode has both capabilities, independently gated by `opencode.live` (shared-service
sessions) and `opencode.acp` (fleet-owned background runs), verified at 2.2.7.

`vi` contains `id`, `installed` (boolean), `rawVersion`, parsed `version`, `status`,
`tested`, `features`, `overrides` and `on(id)`. Unknown ids return false from `on`.
Each feature records `enabled`, `source`, `since` and `verified`. Doctor exposes the
parsed version as `installed`, not the internal boolean. See the command reference's
[feature registry and override examples](commands.md#version-compatibility).

Long context is best effort and never refused. An explicit `default` is refused when
`capsOf(vendor).context` is false; effort is refused when its cap is false. Invalid
context values error. `paramRefusal` uses the disabled feature's requirement and fix,
or adapter text if no feature gates that parameter. Workflow agents throw that refusal
instead of exiting the process. Missing CLI, override, old version and missing help
flag each have a different hint. The exported legacy `refusalMessage('effort')` retains
Copilot's old text for compatibility; commands use the detected gate.

## Copilot output and sessions

Copilot CLI supports spawning and resume, plus messaging to fleet-owned ACP background
runs. Interactive Copilot sessions cannot be messaged or registered. On the `-p` path,
1.0.107's independently detected gates enable JSONL
progress, `--reasoning-effort`, `--context`, and a UUID chosen before spawning with
`--session-id` (also used on resume). Premium requests are rendered as usage. Its
0.0.369 plain-text stdout is collected and converted at
exit into the normal event union (`assistant_text` and `turn_complete` for a clean,
non-empty answer; `turn_failed` otherwise). Its session id comes from a private
per-run `--log-dir`, polled for `session-<uuid>.log` and removed at exit. Consumers
use the same event/state model as Claude and Codex. Copilot `ephemeral` means
delete-after-run because its CLI always saves a session. Unsupported vendor
operations refuse with exit code 3, distinct from errors (1) and queued delivery
failures (2).

## OpenCode output and sessions

OpenCode 2.2.7 supports foreground/background spawning, resume, clean and workflow agents.
`opencode.live` enables `joinLive`; `opencode.acp` enables `steerOwned`, both from version 2.2.7.
Foreground, workflow and gate-off background runs use `run --standalone --format json` and read the prompt from stdin. Each private server
uses the shared session database but receives fleet's per-run environment and configuration.
Both child cwd and `PWD` are set for fresh sessions; resumes use the session's stored location.

Fleet chooses a `ses_` id before spawning when the session-create feature is enabled.
It has 12 hex characters of descending time and 14 random base62 characters. Short names use
the random tail. Without that feature, the parser discovers `sessionID` from the JSON stream.
The stream has per-step text, reasoning, completed tools, usage, cost, retries, background waits
and errors; only process exit finishes a turn. A successful, non-empty answer emits
`turn_complete`, with cumulative usage/cost and the last step's text; signals and empty answers fail.

On the JSON `run` path, models must be `provider/model[#variant]`; effort appends `#variant` to an explicit model.
Unknown models and variants pass through for OpenCode to reject. Explicit default context is refused.
Read-only selects `fleet-read-only`, merged into `OPENCODE_CONFIG_CONTENT`, permitting only
read/glob/grep and denying `.env` reads. Workspace-write selects `build --auto`.
These are OpenCode permission policies, not OS sandboxes; plugins and managed policies can
change rules, and workspace-write shell commands can write anywhere the user can.

New sessions are archived unless `--persist keep`; archive hides them from the TUI and `-c`,
but not `session list`. Resumes omit `--archived`. Ephemeral sessions and successful auto sessions
are deleted through `opencode session delete --standalone <id>`; failed auto sessions remain resumable.
The resume guard uses `opencode api --standalone session.get --param sessionID=<id>` to avoid
silently creating an empty session. Missing binaries/timeouts count as unknown/found so the resume
fails visibly. A hard kill can leave an archived orphan. Concurrent private servers share SQLite; at 2.2.7 this
was exercised live with 24 simultaneous workflow agents, 16 simultaneous tool-using agents, and 10
overlapping `--bg` ACP runs (reads, writes, steering, stop/resume) with no busy errors and no
leftover sessions. Higher concurrency is untested.

Background runs with `opencode.acp` enabled use exactly `opencode acp`, a private server with
the same database. ACP chooses the session id; fleet records it before configuring the session.
The optional `acp.configure(spec, vi)` seam returns ordered `{configId, value, flag}` settings.
Core checks the offered options, calls `session/set_config_option` and re-reads options after each
reply. OpenCode applies model, effort (also from `#variant`), then mode. Effort options depend on
the selected model. The read-only mode is always explicitly set; a missing mode or RPC error fails
startup before any prompt, keeping the recorded id resumable under auto/keep.
ACP uses the offered options as its model/effort authority rather than the `run` preflight
syntax checks. An explicit effort overrides a model's `#variant`; without an explicit model,
effort can be applied only if the session already offers that setting. The live 2.2.7 capture
had model and mode options but no effort option for the probed proxy model; model-dependent
option changes are handled by re-reading each configuration reply.

The optional `acp.permission(options, spec)` seam returns a permission outcome. OpenCode rejects
read-only asks and selects `allow_once` for writable runs; adapters without the seam retain
auto-allow behavior. `usage_update` USD cost is recorded as **session cost so far**, not summed
across turns. Steering reuses cancel/re-prompt by default and waits for the current turn with
`--queue`. Core passes the run's recorded cwd separately on resume. Every ACP adapter uses
explicit/saved cwd, then recorded run cwd, then the shell's cwd for `session/load` or `session/new`.
This also makes Copilot background resume load in its original directory when no cwd was saved.
Non-ACP commands ignore the recorded run cwd. ACP does not archive sessions;
ephemeral and successful auto sessions are deleted using the same standalone delete command.

### OpenCode interactive messaging

Interactive sessions on the shared background service accept messages through `opencode api`.
Fleet checks `<XDG_STATE_HOME or ~/.local/state>/opencode/service.json` and its live pid before
calling the CLI, preventing `api` from auto-starting a service for a headless session. It retains
only `url` and `pid`; authentication stays with OpenCode. After checking `session.get`, fleet
always sends `session.prompt` with `delivery: "queue"`: it wakes an idle session; a busy one
reads it when its current turn ends (same as Claude/Codex). A prompt reply must include a
message id to confirm admission; delivery failures use the existing exit-2 pull-mode inbox
fallback. Live `--queue` is refused for every vendor; the flag applies only to running ACP
background agents. Live success uses the same delivery message as other vendors.

The adapter has no discovery scan: session lists are project-scoped and include private runs.
The phonebook is populated by the plugin, `register`, or `rename`; an unregistered valid `ses_`
id resolves directly. Reachability requires a valid id and a running service. List rows show
`live: null` (known) when the service is up, `false` otherwise, without checking each session.
Private servers (`--standalone` and fleet-run agents) return a missing-session error on this
service; running fleet ACP agents remain addressable by their run handle. All fleet-run children
receive `FLEET_OPENCODE_OWNED=1`, so self-renaming from their shell tools is refused.

`install-hooks` writes a marked plugin at `<opencode config>/plugins/fleet-register/index.js`
and upserts the managed block in that config directory's `AGENTS.md`. The config directory is
`OPENCODE_CONFIG_DIR`, else `<XDG_CONFIG_HOME or ~/.config>/opencode`. Foreign plugins are left
untouched; managed v1 copies are upgraded to v2. The plugin asynchronously runs
`register-hook --vendor opencode` for top-level `session.created` and `session.execution.started`
events using the existing `{session_id, cwd, source}` stdin shape. A per-instance Set prevents
duplicate registration. Plugins load lazily per location: execution start recovers the first
session when creation happened before subscription. Execution events carry only `sessionID`,
so `ctx.session.get({sessionID})` supplies `data.parentID` to exclude child agents. Cwd comes
from the event's `location.directory`, falling back to `ctx.location.directory`. It never
blocks session startup; an existing service needs an idle restart after plugin installation.
Resume does not emit creation, but execution start can register it; existing registry entries
persist by id. `rename` self-identifies
from `OPENCODE_SESSION_ID` or an explicit `--session`. Channel-suffixed service files and pid
reuse remain limitations of the service check.

## ACP transport

The generic ACP section follows `cmdBgRun` in `fleet`. `spawnSpec` validates and normalizes
options for both spawn builders. `buildAcpCommand` takes the adapter's `acp.head(vi)` and
reuses only the existing steps named by `acp.steps`, in adapter order, with the same
always/truthy rules as the `-p` builder. Copilot uses `--acp --allow-all-tools` and the
`model`, `effort`, `context` and `writable` steps. Foreground and workflow agents keep `-p`.

`startAcpChild` owns the agent process and turn lifecycle. `acpClient` speaks newline-framed
JSON-RPC over child stdin/stdout; `normalizeAcpUpdate` and `flushAcpTurn` produce the shared
event union, and `trackRunState` updates the same state as the ordinary runner.
`openRunSocket` exposes message delivery from the writer; `deliverToRun` is the send-side client.

The ACP client numbers requests from 1 per child, ignores blank, invalid JSON and non-object
lines, settles known response ids, and ignores unknown ids. Only `session/update`
notifications reach the normalizer. Agent permission requests select the first option
whose kind starts with `allow`, falling back to the first option, unless the adapter supplies
`acp.permission(options, spec)` to choose the outcome; other agent requests
receive `-32601` (`Method not found`). Child exit rejects pending requests with `agent exited`.

| Phase | Delivery | Exit |
| --- | --- | --- |
| `starting` | Default messages append to the first prompt (`idle`); `--queue` messages enter the pending list (`queued`). | `initialize` must return protocol version 1; then `session/new` or `session/load`, a `session` event, optional `acp.configure` settings, and the first prompt. Startup errors fail the run. |
| `in-turn` | Default delivery stores steering messages, flushes text and sends `session/cancel` once (`interrupted`). `--queue` stores messages without cancelling (`queued`). | After the prompt response, steering messages become a new prompt first; otherwise emit the result, then send pending messages or enter `closing`. |
| `closing` | Reject with `ended`. | End stdin; send SIGTERM after 2 seconds if needed; finish on child close. |
| `stopping` | Reject with `ended`; discard pending, steering and startup messages. | Flush, cancel an in-flight turn and wait up to 3 seconds, then end the child as in `closing`. |

Steering waits up to 10 seconds for the in-flight response, then sends a new prompt even
if the response has not arrived. Normally prompts are serialized. Multiple steering messages
or queued messages are joined with blank lines. If the response says `cancelled`, the steering
prompt includes a note explaining the interruption and asking the agent to finish its original
task unless the message changes it. The timeout fallback includes that note too. If the turn
finished before cancellation, its result is emitted and no interruption note is added.

Updates use `params.update.sessionUpdate`:

| Update | Normalized events |
| --- | --- |
| `agent_message_chunk` with text content | Buffer assistant text; drop chunks after `cancelSent`. |
| `agent_thought_chunk` with text content | Buffer reasoning. |
| `tool_call` | Flush buffered reasoning then assistant text; emit `tool_begin` with kind (or `tool`) and command/title truncated to 120 characters. Track its id; completed/failed calls also emit `tool_end`. |
| `tool_call_update`, completed/failed | Emit `tool_end` using the tracked kind (or `tool`), with `ok` true only for completed; remove the id. |
| `usage_update` with USD cost | Store session cost so far on the turn; no immediate event. |
| Other tool statuses, `session_info_update`, `available_commands_update`, other updates | No events. |

Flush clears both buffers and records the last assistant text. An `end_turn` response with
text emits `turn_complete` with `res.usage || null`, optional `costUsd` (session cost so far, when non-null), and the last text. An empty answer emits
`turn_failed` (`the agent returned an empty answer`); other stop reasons emit `turn ended: <reason>`;
request errors emit their message. Startup failures begin `ACP startup failed:`. Unexpected
child exits fail the run; deliberate closing uses exit code 0. Stderr passes through the
adapter's `cleanStderr` when provided.

### Run socket and records

The writer records `_meta.acp: true` (or `_resume.acp` for that attempt) and `_meta.stream: true`
for an ACP spawn. `_acp` records the socket and writer pid, or `socket: null` and an error if
binding fails; the agent keeps running without steering on bind failure. Successful delivery
appends `_msg` with time, mode and the first 500 characters of the prefixed payload.
`readRun` uses the current attempt's metadata and last `_acp` record.

`send` routes by the run log, never by current capability detection. Changing the feature
override later does not strand a running ACP agent. The socket path is
`RUNS_DIR/<sha256(handle)[0:16]>.sock`; the client computes it from the handle and never
connects to a path taken from a log.

Each connection carries one JSON request line (maximum 1 MiB, 5-second timeout), one reply
line, then closes. The text includes the normal `[fleet message from X]` prefix:

```json
{"op":"send","text":"[fleet message from me]\nnew direction","queue":false}
```

Possible replies:

```json
{"ok":true,"delivered":"idle"}
{"ok":true,"delivered":"interrupted"}
{"ok":true,"delivered":"queued"}
{"ok":false,"error":"ended"}
{"ok":false,"error":"bad-request"}
```

`bad-request` covers invalid JSON, an operation other than `send`, empty/non-string text,
or an oversized request. There is no stop operation and no inbox fallback. `fleet stop`
still sends SIGTERM to the writer, whose handler performs ACP cancellation and shutdown.

The run ends when a turn ends with no steering or pending messages. Each steered or queued
batch becomes another prompt; there is no steady idle session waiting for messages.
Requests during closing/stopping receive `ended`. The socket is removed when the writer
exits; clean and finished-run reaping also remove stale sockets left by SIGKILL.

ACP chooses a new session id, recorded through the normal `session` event so persistence,
cleanup and resume use the existing state model. Background resume with the gate enabled
uses `session/load` with the saved id after the usual existence guard; replay updates are
ignored until loading completes. Foreground resume and `--fg` keep the ordinary `-p` path.
Stop retains sessions in `auto`/`keep`; `ephemeral` still deletes them.

### Gate and security

`copilot.acp` is verified at 1.0.107 and probes `--acp`; it follows the standard override,
missing-CLI, help and version resolution order. With the gate off, background spawning
uses `-p`, `_meta` omits `acp`, no `_acp` record or socket exists, and Copilot mid-run delivery
is refused. The detached writer inherits `FLEET_FEATURES`. Forcing the gate on against an
old CLI fails ACP startup and leaves no resumable session.

The per-run socket has mode 0600 inside the 0700 runs directory and no token. This is
acceptable for local delivery because the directory is the access boundary: macOS may not
enforce the socket's file mode. Binding uses umask 077 and explicitly sets mode 0600.
The hashed filename limits handle length, but a long data-directory path can still exceed
the Unix socket path limit and leave the run without messaging. There is no daemon or HTTP listener.

## Adding a vendor

For a hypothetical CLI named `orbit`, suppose its checked release accepts prompts on
stdin, emits JSONL, saves sessions, and has no live messaging. This is an example of
applying the contract, not a supported fleet vendor.

1. Add `ORBIT` and its helpers inside the vendor section. Supply `id: 'orbit'`, identity,
   `caps`, `bin`, `prompt: 'stdin'`, a fresh-array `head(task, vi)`, ordered `steps`,
   `parser(vi)` and `deleteSession(id)`. Return `{line}` from its JSONL parser; implement
   its real session layout in deletion and, if needed, `sessionExists`.
2. Add `orbit: ORBIT` to `ADAPTERS` in display order. Supply optional members only where
   the CLI supports them. With no live messaging, omit `deliver` and `self`.
3. Declare `testedVersions` and `features` for each version-dependent flag or behavior,
   using the release actually checked. If it always saves, set `nativeEphemeral: false`
   so core deletes ephemeral sessions after the run.
4. Supply `text` refusals for unsupported operations and parameters whose boolean caps
   are false, plus applicable help, doctor and no-progress notes. A disabled param gate
   supplies its own refusal; `long` context always remains best effort.
5. Add parser fixtures and translation tests with injected detection, including argv
   ordering and persistence behavior. Test cleanup/discovery if `prepareRun` supplies them.
6. Pass contract, source guard, fake-vendor, runner and golden tests without core edits.
   Update the command reference's vendor tables. Core must not acquire quoted vendor ids
   or vendor-specific branches outside the marked section.

If the CLI exposes an ACP server, add `acp: {feature?, head(vi), steps}` and, for versioned
support, a feature gate with `caps: {steerOwned: true}`. Set `joinLive` according to whether
the CLI can reach sessions fleet does not own; it need not be true for ACP. Core supplies
background steering, stop and resume without vendor-specific core edits. Test the protocol
and selected argv steps as well as the ordinary spawn path.

## Adding a feature gate

1. Set `since = verified` to the version checked live.
2. Add a probe if help reliably lists the flag.
3. Add `caps` when lifting a capability, and `param`/`fix` for a gated fleet flag.
4. Read `vi.on(id)` in the step, parser or preparation member.
5. Add registry tests for enabled, disabled by a missing help flag, disabled by version
   fallback, and forced on/off by override. Add translation or parser fixtures for the
   changed behavior; a registry entry alone does not alter argv or parsing.
6. Update `testedVersions.max` and the command reference's tested-range and feature tables.

CLI and UI can consume the same session/run records. Shared state is safe under concurrent fleet
processes without a daemon. Every registry change is a load/mutate/save inside `updateRegistry`, which
holds an `O_EXCL` lock file (`registry.json.lock`, the owner's pid) and replaces the file atomically;
session-start name selection happens inside the same lock. Inbox appends and `inbox --drain` share a
per-inbox lock, so a message cannot arrive between drain's read and delete. A lock whose owner is dead
or that is older than 10 s is broken; waiters give up after 15 s. A run handle owns its run log and
any vendor session it still records: `spawn` refuses an explicit handle that is running or still owns
a saved session, and moves the default handle to the next free `-N` suffix, so cleanup and resume
always reach the session they were created for.
