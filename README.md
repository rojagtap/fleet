# Local Agent Fleet: one command for every coding agent you use

Get Claude Code, Codex, OpenCode and GitHub Copilot CLI working together. Claude Code, Codex and OpenCode sessions find and message each other while they are open. Any of the four can run as a subagent, a workflow step or a background worker that you can message while it runs. Copilot CLI is the one limit: an open interactive Copilot session can't receive messages. Your agent learns one tool, `fleet`, instead of each vendor's own commands.

![Claude Code and Codex sessions side by side, sending messages through Fleet.](docs/media/fleet-sessions.gif)

You keep working the way you already do. Open your sessions, then just ask:

> *"Ask a GPT subagent to work out the math, then use its answer."*
>
> *"Send my Codex session the failing test and ask what it thinks."*
>
> *"Run Claude and GPT reviews in parallel and merge them."*

Your agent finds the other sessions and runs the right Fleet commands itself.

## Why Fleet exists

Different models are good at different things. In my experience, Claude is strong at coding, system design and following instructions. GPT models are strong at math, research and writing, and cost less per task. A good split is often: Claude writes a precise spec, GPT does the long work.

Doing that by hand is painful. You copy text from one chat to the other, look up session ids, and teach each agent how to drive the other vendor's CLI. Each vendor speaks its own dialect (`codex queue`, `claude -p`, Copilot's ACP mode, `opencode run`), and every skill or instruction you add to teach it costs context in every session.

Fleet puts one interface in front of all of them:

- **One command set for every vendor.** `spawn`, `send`, `status`, `resume` and `workflow` work the same for Claude, Codex, OpenCode and Copilot. Pick the vendor, model, effort and prompt. If a vendor can't do something, Fleet says so (exit code 3) and does nothing.
- **Sessions find each other by name.** Every new or resumed session registers itself. Ask your agent to "message my reviewer session" and it finds it with `fleet list`. No ids to copy.
- **Subagents from any vendor.** Claude Code, Codex and OpenCode can each start a subagent from any of the four vendors, Copilot CLI included. For example, Claude starts a Codex subagent, or Codex starts a Claude or Copilot one. The result comes back to the session that asked.
- **Cross-vendor dynamic workflows.** Claude Code's dynamic workflows run only Claude subagents. Fleet runs the same kind of JavaScript script (`agent()`, `parallel()`, `pipeline()`), and each `agent()` call picks its own vendor, model and effort. Runs can be resumed if they die.
- **Uses the logins you already have.** Fleet drives the vendor CLIs you are signed in to, so subscription plans work. No API keys, no proxy, no daemon.
- **Built to grow.** Each vendor is one adapter. When a vendor adds a feature, or you want another agent CLI, it is added once in Fleet and your agents use it the same way.

## Install

Use Node.js 20+ on macOS or Linux. The installer needs Python 3.11+. Install and sign in to the agent CLIs you want to use (`claude`, `codex`, `opencode`, `copilot`). You only need the ones you use.

```sh
git clone https://github.com/rojagtap/fleet
cd fleet
python3 install.py
export PATH="$HOME/.local/bin:$PATH"
fleet doctor
```

`fleet doctor` shows which vendors it found and what each one supports.

Prefer a release? Download `agent-fleet-cli-1.0.1.zip` from [Releases](https://github.com/rojagtap/fleet/releases), unzip it, and run the same installer. Or run `npm install -g ./agent-fleet-cli-1.0.1.tgz` with the attached tarball. Neither needs a compiler or third-party packages. The package is named `agent-fleet-cli`; the command is `fleet`.

## Teach your agents Fleet

Preview the changes, then apply them:

```sh
fleet install-hooks --dry-run
fleet install-hooks
```

This does two things for Claude Code, Codex and OpenCode:

1. **Adds a session-start hook** (a plugin for OpenCode) so every new or resumed session registers itself with Fleet.
2. **Adds a short Fleet block** (about 30 lines) to your global `~/.claude/CLAUDE.md`, Codex `AGENTS.md` and OpenCode `AGENTS.md`. It teaches the agent `list`, `send` and `inbox`, and points to the full reference only when it needs more.

Unrelated hooks and text in those files are left alone. Restart sessions that were already open, and trust the Codex hook if Codex asks.

Copilot CLI gets no hook or block: its interactive sessions can't register with Fleet. Your other agents still start Copilot subagents and workers with `fleet spawn copilot`.

From now on you talk to your agent. It runs Fleet for you.

## Use it from your agent

You don't run Fleet yourself. Ask your agent for the result you want, and it uses Fleet. The commands are shown folded below only so you can see what happens.

### Hand part of the work to another vendor

In Claude Code, say what you need and who should do it:

> Our API allows 120 requests a minute and each sync makes 7. How many syncs fit in an hour with a 20% safety margin? Have a GPT subagent do the math with fleet, then set `MAX_SYNCS_PER_HOUR` in config.py.

![Real Claude Code session: you ask for the rate-limit math and name a GPT subagent. Claude starts a Codex subagent with fleet, the answer comes back as a message, and Claude sets the value in config.py. The working time is sped up.](docs/media/fleet-subagent.gif)

Claude starts a Codex subagent, keeps working or waits, gets the answer back as a message, and finishes the task with it. Codex can do the same with `fleet spawn claude`.

<details>
<summary>What Claude runs</summary>

```sh
fleet spawn codex "Math only, no file changes. An API allows 120 requests per minute. Each sync makes 7 requests. \
  How many whole syncs fit in one hour if we keep a 20% safety margin? Show steps." \
  --sandbox read-only --name sync-math --from sync-demo
```

Other options your agent can choose: `--model`, `--effort`, `--sandbox workspace-write` (may edit files), `--mcp docs` (only these MCP servers), `--context long|default`. A background run can be steered with `fleet send <handle> "..."`, stopped with `fleet stop`, and continued after an interruption with `fleet resume`. See [Commands](docs/commands.md).
</details>

The subagent is a new session with no access to your chat, so your agent gives it the facts it needs.

### Talk to a session that is already open

Open Claude Code in one terminal and Codex in another, as you normally would. OpenCode works the same way. Each session registers itself with Fleet, named after its folder (or the name you gave it). Claude Code and OpenCode register when they start (OpenCode at the latest on its first turn); Codex after its first message. Copilot CLI sessions can't be reached this way. Then, in Codex:

> Use fleet to say hi to the Claude session. Introduce yourself, and let it know it can message you back the same way.

In real work you would ask something like "ask the Codex session what it thinks of the retry change, and agree on a fix with it".

![Real Claude Code (left) and Codex (right) sessions in one project. Codex says hi to the Claude session through fleet and introduces itself. Claude wakes up, replies through fleet by itself, and Codex wakes up to read it. Waiting time is sped up.](docs/media/fleet-sessions.gif)

The message appears in the other session. Its answer comes back the same way. The Fleet block tells both sides to coordinate, not redo each other's work.

<details>
<summary>What the agents run</summary>

```sh
fleet list                                            # who can I reach?
fleet send codex-session "What do you think of the retry change?" --from claude-session
```

An idle session picks the message up right away. A busy Claude session sees it between steps; a busy Codex or OpenCode session sees it when its current turn ends. OpenCode sessions must run on OpenCode's shared background service; sessions started with `--standalone` can't be reached.
</details>

### Run several agents as one dynamic workflow

In Claude Code, say:

> Write a fleet workflow where Claude and GPT each review the retry module, and GPT merges their notes. Run it.

<details>
<summary>What Claude writes and runs</summary>

```js
// review.wf.js
const reviews = await parallel([
  () => agent(`Review ${args.target} for bugs.`, { vendor: 'claude' }),
  () => agent(`Review ${args.target} for bugs.`, { vendor: 'codex', effort: 'high' }),
]);
return await agent(`Merge these reviews:\n${reviews.filter(Boolean).join('\n---\n')}`, { vendor: 'codex' });
```

```sh
fleet workflow review.wf.js --args '{"target":"src/retry.py"}' --name retry-review
```

- `agent(prompt, options)` runs one subagent. Options: `vendor`, `model`, `effort`, `sandbox`, `cwd`, `mcp`, `context`, `label`.
- `parallel([...])` runs calls at the same time and waits for all of them.
- `pipeline(items, stage1, stage2)` moves each item through the stages without waiting for the others.
- `log(msg)` reports progress. `--cap` limits how many agents run at once (default 6).
</details>

If the run is interrupted, `fleet resume retry-review` runs the script again: finished calls return their saved answers, the call that was running continues its session, and the rest run fresh. See [examples/](examples/).

## See everything in one place

```sh
fleet dashboard
```

A live terminal view of all sessions, subagents and workflow runs across vendors. Tab switches views, arrow keys or j/k select a row, q quits. `fleet dashboard --once --json` prints the data once.

Other commands: `fleet list` shows every session Fleet can reach. `fleet rename <name>` renames the current session right away. `fleet inbox --name <me>` reads messages that could not be delivered live.

## How sessions find each other

1. The session-start hook runs `fleet register-hook`. It records the session's name, vendor, session id and folder in `~/.fleet/registry.json`.
2. The name is the one you gave it (`FLEET_SESSION_NAME`, or Claude's `--name` / `/rename`). If you gave none, it is the folder name, with `-2`, `-3` added when two sessions share a folder; unnamed Claude sessions can reuse names held by dead Claude sessions whose sockets are gone. As a last resort it is `<vendor>-<first 8 characters of the id>`.
3. `fleet list` also finds sessions that never registered. It looks for live Claude Code inbox sockets and reads Codex's own session index, so Codex's automatic session titles show up too.
4. `fleet send` looks up the name. Claude gets the message through its inbox socket and wakes up if idle. Codex gets it through `codex queue` and reads it on its next turn. OpenCode gets it through its shared service. If live delivery fails, the message is saved for `fleet inbox`.

## What each vendor supports

| | Claude Code | Codex | OpenCode | Copilot CLI |
|---|---|---|---|---|
| Spawn subagents, resume, workflows | yes | yes | yes | yes |
| Message an open interactive session | yes | yes | yes (shared service) | no |
| Message a running background subagent | yes | yes | yes (over ACP) | yes (over ACP, 1.0.107+) |
| Session-start hook and Fleet block from `install-hooks` | yes | yes | yes (a plugin) | no |
| Pick MCP servers per worker (`--mcp`) | yes | yes | no | yes |
| What `--sandbox read-only` uses | plan permission mode | OS sandbox | Fleet agent limited to read, glob and grep | tool deny list |

Run `fleet doctor` for the exact features of your installed versions. Details: [vendor setup and permissions](docs/vendor-setup.md).

## How it compares

Checked in December 2026 against each tool's documentation. Messaging here means reaching an already-open interactive session. Starting an agent means creating a new worker. "Not documented" means the docs did not establish support.

| Tool | Message an open session of another vendor | Start another vendor's agent | Direction | Agent CLIs | Resumable mixed-vendor workflows |
|---|---|---|---|---|---|
| [Fleet](https://github.com/rojagtap/fleet) | Yes: Claude Code, Codex, OpenCode | Yes | Both ways | Claude Code, Codex, OpenCode, Copilot CLI | Yes: script replay |
| [OpenAI Codex plugin for Claude Code](https://github.com/openai/codex-plugin-cc) | Not documented | Yes: Codex workers | Claude to Codex | Claude Code, Codex | Not documented |
| [peer](https://github.com/oesoll/peer) | Yes, if Codex was started through peer | Yes, needs tmux | Both ways | Claude Code, Codex, others | Not documented |
| [Agent Intercom](https://github.com/dataforxyz/agent-intercom-codex) with [Orc Boss](https://github.com/dataforxyz/orcboss) | Yes: connected adapters | Yes: Orc Boss | Both ways; managed spawning | Pi, Codex, Claude Code, OpenCode | Not documented |
| [omegacode](https://github.com/SawyerHood/omegacode) | Not documented | Yes | Script to workers | Codex, Claude Code, OpenCode, pi | Yes |
| Native [`codex queue`](https://developers.openai.com/codex/cli/reference/) | Into Codex only | No | Shell to Codex | Codex | No |
| [Claude Code agent teams](https://code.claude.com/docs/en/agent-teams) | No: Claude only | No: Claude only | Both ways within Claude | Claude Code | No: Claude only |

Fleet messages open Claude Code, Codex and OpenCode sessions. It also messages Fleet-started background workers across all four CLIs. peer's Codex sessions must start through peer; spawning needs tmux or its companion session manager. Agent Intercom connects sessions through adapters. Orc Boss adds mixed-vendor workers managed from Pi or opt-in OpenCode; its Boss teams and their pause/resume are Pi-only.

### When another tool fits better

- Use the OpenAI Codex plugin for Claude Code if you want Claude to ask Codex for a review with history transfer.
- Use peer if you need messaging across machines.
- Use omegacode if you want ready-made workflows with a browser viewer.
- Use Claude Code agent teams if you only use Claude and want shared tasks and teammate messages.

Fleet combines named live-session messaging, workers across vendors and resumable mixed-vendor JavaScript workflows in one CLI.

## Good to know

- **`✓ delivered` isn't a read receipt.** An idle session picks a message up right away; a busy Codex session reads it after its current turn.
- **For Claude to Claude, use Claude Code's own `SendMessage`.** It is richer. Fleet is for the cross-vendor lane.
- **Subagents don't share your chat.** Give them the paths and facts they need.
- **Workflows run as you.** Run only scripts you trust. Resume replays the script, so keep prompts repeatable.
- **Keep Fleet state private.** `~/.fleet` (or `FLEET_DATA_DIR`) can hold messages and local tokens.
- **No daemon.** Native Windows messaging and process handling are experimental.

## Uninstall

For a ZIP or checkout install, remove the `fleet` launcher and `share/fleet/<version>` from the install prefix. For npm, run `npm uninstall -g agent-fleet-cli`. Your Fleet state stays. If you installed hooks, remove the Fleet hook entries and the marked Fleet block from your agent instruction files.

## Docs and development

- [Commands](docs/commands.md) · [Vendor setup](docs/vendor-setup.md) · [Architecture and adapter interface](docs/architecture.md)
- [Dependencies](DEPENDENCIES.md) · [License](LICENSE) · [Releasing](RELEASING.md) · [Workflow examples](examples/)
- From the checkout, run `npm test` and `npm run check`. Neither downloads packages.

## More tools for working with coding agents

- [agent-context-kit](https://github.com/rojagtap/agent-context-kit): start every session with less context. MCP servers off by default, hidden skills, hooks instead of long instructions.
- [designmap](https://github.com/rojagtap/designmap): keep track of the low-level design while your agent writes the code.
- [wstool](https://github.com/rojagtap/wstool): one folder per feature, with worktrees across repos and a briefing your agent reads at start.
