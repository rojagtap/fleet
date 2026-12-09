# Local Agent Fleet — Bridge Claude and GPT

With Fleet, Claude Code and OpenAI's Codex CLI can spawn subagents and message live sessions in either direction.

> **Claude → GPT:** Second opinion: what should we test for an empty CSV?  
> **GPT → Claude:** Test a file with headers but no data rows.

- Message the session that already has the context.
- Start a fresh subagent and get its answer back in your chat.
- Run both vendors side by side in one JavaScript workflow.

<!-- Demo GIF: docs/media/handoff.gif — Claude Code asks a live Codex session a question and gets the reply. -->

## Install

Use Node.js 20+ on macOS or Linux. The installer needs Python 3.11+. Install and sign in to `claude` and `codex` separately for the examples below.

```sh
git clone https://github.com/rojagtap/local-agent-fleet-cli
cd local-agent-fleet-cli
python3 install.py
export PATH="$HOME/.local/bin:$PATH"
fleet --version
fleet doctor
```

Prefer a release? Download `agent-fleet-cli-1.0.0.zip` from [Releases](https://github.com/rojagtap/local-agent-fleet-cli/releases), unzip it, and run the same installer. Or install the attached npm tarball with `npm install -g ./agent-fleet-cli-1.0.0.tgz`. Neither route needs a compiler, a source build, or third-party runtime packages.

The package and share directory are named `agent-fleet-cli`. The command is `fleet`. If you already have a command by that name, check `command -v fleet`.

## Message a running Claude Code or Codex session

Preview the hook and instruction changes for Claude Code, Codex, and OpenCode:

```sh
fleet install-hooks --dry-run
```

If the preview looks right, run `fleet install-hooks`. The hooks register new or resumed sessions. The instructions tell your agents how to use Fleet.

Restart any sessions that were open before you installed the hooks. Trust the Codex hook if prompted.

Start the two CLIs in separate terminals:

```sh
# Terminal 1
FLEET_SESSION_NAME=builder claude

# Terminal 2
FLEET_SESSION_NAME=reviewer codex
```

For live delivery, Claude Code needs a reachable inbox socket and your Codex build must have `codex queue` (`codex queue --help`).

Ask `builder` to run this, or run it from a shell:

```sh
fleet list
fleet send reviewer 'What should we test for an empty CSV?' --from builder
```

In `reviewer`, ask Codex to send back its answer:

```sh
fleet send builder '<your answer>' --from reviewer
```

## Spawn a GPT subagent from Claude Code

A subagent is a separate session of that vendor's CLI. It does not inherit the caller's chat.

Give it the task and any paths or context it needs. Keep `builder` registered so `--from builder` can route the answer back.

```sh
fleet spawn codex 'Suggest edge cases for an empty CSV import. Do not edit files.' --name import-review --bg --from builder
fleet status import-review
```

If the run stops and `status` shows a resume hint, run `fleet resume import-review`. Going the other way? Use `fleet spawn claude` from Codex and pass `--from reviewer` to send the result back there.

## Run Claude and Codex in one JavaScript workflow

Save this as `review.wf.js`. Both agents review the same problem. `parallel()` waits for both, then Codex combines their notes.

```js
const reviews = await parallel([
  () => agent(`List edge cases for ${args.subject}.`, { vendor: 'claude' }),
  () => agent(`List edge cases for ${args.subject}.`, { vendor: 'codex' }),
]);
const notes = reviews.filter(Boolean);
if (!notes.length) throw new Error('Neither worker returned a review');
const summary = await agent(`Merge these notes:\n${notes.join('\n---\n')}`, { vendor: 'codex' });
if (!summary) throw new Error('The summary worker did not return a result');
return { summary };
```

```sh
fleet workflow review.wf.js --name import-check --args '{"subject":"an empty CSV import"}'
# If interrupted:
fleet resume import-check
```

Each `agent()` call can pick its vendor, model, and effort. Use `pipeline()` to move each item through its stages without waiting for the rest. Use `log()` to report progress. Fleet logs runs in `~/.fleet/wf-runs/` by default.

## Use OpenCode or GitHub Copilot CLI

Fleet can start and resume subagents in both. Install and sign in to `opencode` or `copilot` separately. You only need the vendors you use.

## See sessions and runs in the dashboard

Run `fleet dashboard`. It refreshes every two seconds. Tab switches views; arrow keys or j/k select a row; r refreshes; q quits. The footer suggests a command for you to run.

Use `fleet dashboard --once` for one frame, or add `--json` for data. Without an interactive terminal, one frame is the default.

## Good to know

- **`✓ delivered` isn't a read receipt.** Codex queues messages without interrupting a turn. Claude can wake when idle. If Fleet falls back to the inbox, read it with `fleet inbox --name <recipient>`.
- **A `known` Codex session may not be open.** If a session is missing, check the hooks, `fleet list --registered-only`, and `fleet doctor`. See [delivery and manual registration](docs/commands.md#concepts).
- **Resume needs a saved session.** Foreground runs stream where supported and are temporary by default. Background runs default to `--persist auto`: Fleet can resume an interrupted run once it has the session ID. Fleet normally cleans up on success. Use `--persist keep` to resume after success and `fleet clean <handle>` to remove the saved run.
- **Workflow resume replays the script.** The default `auto` mode reuses results for matching finished calls and resumes unfinished calls if their sessions are available. Keep prompts and options repeatable. Run only scripts you trust: they run as you, and their side effects can repeat. See the [workflow reference](docs/commands.md#fleet-workflow-scriptjs).
- **Messaging and permissions vary by vendor.** OpenCode needs the shared service for interactive messages, not `--standalone`. Interactive Copilot sessions can't register or receive messages. Some OpenCode and Copilot background subagents can receive messages over ACP. See [vendor setup and permissions](docs/vendor-setup.md).
- **Keep Fleet state private.** It can include messages and local tokens. It defaults to `~/.fleet`; set `FLEET_DATA_DIR` to use another path. `CODEX_HOME` and `FLEET_SOCKET_DIR` override vendor discovery paths.
- **There's no always-on Fleet daemon or terminal manager.** On native Windows, messaging and process handling are experimental.

## Uninstall

For a ZIP or checkout install, remove the `fleet` launcher and `share/agent-fleet-cli/<version>` from the install prefix. This keeps your Fleet state. If you installed hooks, review the managed hook entries and instruction blocks separately. For npm, use `npm uninstall -g agent-fleet-cli`.

## Docs and development

- [Commands](docs/commands.md) · [Vendor setup](docs/vendor-setup.md) · [Architecture](docs/architecture.md)
- [Dependencies](DEPENDENCIES.md) · [License](LICENSE) · [Releasing](https://github.com/rojagtap/local-agent-fleet-cli/blob/main/RELEASING.md) · [Workflow examples](https://github.com/rojagtap/local-agent-fleet-cli/tree/main/examples)
- Related: [agent-context-kit](https://github.com/rojagtap/agent-context-kit) manages Claude Code and Codex settings and can make per-session MCP launchers. Fleet does not require it.
- Related: [multi-repo-worktree-cli](https://github.com/rojagtap/multi-repo-worktree-cli) puts a feature's Git worktrees and Claude Code handoff in one folder. It installs separately.

From the checkout, run `npm test` and `npm run check`. Neither needs a package download.
