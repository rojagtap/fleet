# Fleet vendor setup and permissions

[Install and quickstart](../README.md) · [Command reference](commands.md)

Install and authenticate each provider CLI separately. `fleet doctor` shows detected features and tested ranges: Claude Code 2.1.311, Codex 0.166.0–0.169.0, Copilot CLI 0.0.369–1.0.107, and OpenCode 2.2.7. Those are recorded test ranges, not a guarantee that all releases in or outside them expose the same sockets, hooks or flags. `FLEET_FEATURES=<id>=on|off[,...]` can override detection. An unsupported operation exits 3.

## Live delivery and worker progress

- **Claude Code:** The session needs a live inbox socket and, when applicable, the session token. New and resumed sessions register via the hook when the socket is exposed. `fleet rename <name>` can rename a running session from inside it. A reachable idle session can wake; a busy one can take the message between tool calls.
- **Codex:** Fleet can discover indexed threads even without hooks. Use the hooks to name new sessions early. A successful `codex queue` does not interrupt a turn and does not prove the message has been read. To rename an existing session explicitly, use `fleet rename <name> --vendor codex --session <thread-id>`.
- **Copilot CLI:** 1.x streams progress and supports `--effort`/`--context` when the installed CLI exposes them; older versions return output at exit. Interactive sessions cannot register or receive `send`. Spawn and resume work. Running `fleet spawn copilot --bg` workers accept messages over ACP with `copilot.acp` enabled (detected on 1.0.107). Sending interrupts the current turn; `--queue` waits until it ends.
- **OpenCode:** 2.2.7 is the tested version for foreground and background spawn, resume, all persistence modes, cleanup and workflow `agent(prompt, {vendor: 'opencode'})`. Background agents use ACP when `opencode.acp` is enabled: `fleet send <handle>` interrupts and steers; `--queue` waits. `fleet install-hooks` adds a registration plugin for interactive sessions on OpenCode's shared service. Private `--standalone` sessions cannot receive shared-service messages. Use `provider/model[#variant]`; foreground and workflow effort require an explicit model, and `--context default` is refused.

Spawns ask for the long (1M-token) context where Fleet can choose it, including capable Copilot releases. Read [the spawn options](commands.md#fleet-spawn-claudecodexcopilotopencode-task) for per-vendor exceptions and persistence.

## Choose MCP servers for a worker

```sh
fleet mcp list
fleet spawn claude 'Summarize the test plan' --mcp docs
fleet spawn codex 'Summarize the test plan' --mcp none
fleet spawn claude 'Summarize the test plan' --mcp docs --mcp-config servers.json
```

Use actual names `fleet mcp list` reports. `--mcp a,b` selects only named servers; `--mcp none` selects none. `--mcp-config servers.json` supplies `{"mcpServers": {...}}` definitions instead of reading them from the vendor's usual list, with adapter-specific limits. Claude gets its usual list from `~/.claude.json`, Codex and Copilot from their own `mcp list` commands. Codex only supports selection of servers it already defines; Fleet cannot inject a new definition through the file. OpenCode refuses explicit selection (exit 3). Workflows use `agent(prompt, {mcp: ['a', 'b']})` or `mcp: []` for none. See [per-vendor MCP behavior](commands.md#mcp-servers---mcp---mcp-config).

## Understand the permission modes

Workers request the vendor's restrictive mode by default; `--sandbox workspace-write` or `sandbox: 'workspace-write'` asks for the writable mode. Claude's plan permission mode and Codex's filesystem sandbox are different controls. Copilot applies a tool deny list rather than an OS sandbox. OpenCode read-only uses a Fleet-defined agent that permits read/glob/grep, not an OS sandbox; OpenCode workspace-write allows shell commands anywhere your user can write. Consult the command reference before trusting a worker with sensitive data or assuming a filesystem boundary.

Workflow JavaScript executes with the calling user's permissions. Resume can replay its side effects. Cleanup of saved sessions uses vendor commands or storage layouts; check compatibility before using persistent runs on data you need to keep.
