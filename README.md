# Fleet: run subagents across coding CLIs

Ask your coding agent to start a subagent in **Claude Code, Codex, OpenCode or GitHub Copilot CLI**. The answer comes back to the same chat.

**All tests pass. Can a second model find what we missed?**

> The tests pass, but I don't trust split_bill. Ask a GPT subagent to check its math, then fix what it finds.

Split $10 three ways and the code returns $3.33 per person. **That's $9.99.** A Codex subagent spots the lost cents. Claude fixes the split and adds tests, without leaving the original chat.

![Real Claude Code session: two tests pass, Claude starts a Codex subagent through Fleet, Codex reports lost cents, and Claude fixes the split. All six tests pass. Waiting time is sped up.](docs/media/fleet-bill-split.gif)

## Why Fleet exists

I wanted GPT for the math and research, Claude for the design, and a local model for the straightforward coding. I kept switching terminals and pasting one model's answer into the next chat.

I built Fleet so I could stay in Claude Code and ask:

> Use Fleet to spin up a team of subagents. Have Sol check the retry math. You design the fix, then have Nemotron implement it and Grok review the diff.

For a bigger task, say an order sync that goes over its API limit when a request is retried. Here's who I'd pick for each part of the fix:

| Task | Model and CLI | Why I'd use it here |
|---|---|---|
| Investigate | **GPT-6.1 Sol** or **GPT-6 Astra** in Codex | I'd ask Sol to compare the API docs with our retry logic and check the math. If several workers share the limit, I'd ask Astra to work through the worst case. |
| Design | **Claude Opus 5.5** in Claude Code | Opus already has the project context. I'd have it decide where to enforce the limit so every retry counts, without duplicating the logic in each job. |
| Implement | **NVIDIA Nemotron 3 Nano** running locally through OpenCode | Once the design is clear, I can hand a local model a small, concrete change: move the check and add a regression test. |
| Review | **Grok 4.7** in GitHub Copilot CLI | I want a fresh reviewer that didn't write the fix. Can it find a path where the 121st request still gets through? |

These are example choices, not Fleet defaults. Fleet uses the models and logins available in each CLI. For a local model, configure its provider in OpenCode first.

Then comes the bigger question: **we found this bug in the order sync. Which of our other sync jobs have it too?** That's where I'd ask Claude to write a [dynamic workflow](#hunt-for-the-same-bug-across-a-codebase).

If another session already investigated the bug, I can [message it by name](#talk-to-a-session-that-is-already-open) instead of starting another review.

Your agent learns one set of commands. You don't need a separate Fleet API key.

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

### Start a subagent in another CLI

You only need Claude Code and Codex for the bill-splitter demo. Start Claude Code in the project and ask:

> The tests pass, but I don't trust split_bill. Ask a GPT subagent to check its math, then fix what it finds.

Claude starts Codex as a read-only reviewer and points it to the file. The report comes back to the same session. Claude then edits the code and runs the tests.

<details>
<summary>Example command Claude can run</summary>

```sh
fleet spawn codex "Check the math of split_bill in bill_split.py. Report any case where the shares do not add up. Do not edit files." \
  --sandbox read-only --mcp none
```

To pick a model, your agent can add `--model gpt-6.1-sol` to the Codex command above. Without `--model`, the CLI chooses its default. Other options include `--effort`, `--sandbox workspace-write` (may edit files), `--mcp docs` (only these MCP servers), `--context long|default`. Use `fleet send <handle> "..."` for follow-ups when supported, `fleet stop` to stop a worker and `fleet resume` to continue an interrupted run. See [Commands](docs/commands.md).
</details>

A Fleet subagent is a separate session of the CLI you chose. It doesn't inherit your chat. For a code review, your agent can point it to the files or diff to inspect. For a calculation, the numbers may be enough.

### Talk to a session that is already open

Open Claude Code in one terminal and Codex in another, as you normally would. For OpenCode, use the shared background service, not `--standalone`. Each session registers itself with Fleet, named after its folder (or the name you gave it). Claude Code and OpenCode register when they start (OpenCode at the latest on its first turn); Codex after its first message. Copilot CLI sessions can't be reached this way. Then, in Codex:

> Use fleet to say hi to the Claude session. Introduce yourself, and let it know it can message you back the same way.

If a Codex session has already traced the sync failure, ask Claude: "Use Fleet to ask my Codex session which retries bypass the counter. Add a regression test for that case."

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

### Hunt for the same bug across a codebase

One subagent can trace a retry in one job. Now imagine you have 40 sync jobs. Some count every request themselves. Others rely on a shared client that already handles retries. A search for retry loops will flag both.

In Claude Code, ask:

> Write and run a Fleet workflow to check every sync job for the same bug. Have OpenCode scan the jobs in parallel. For each suspected bypass, have Codex and Copilot independently try to disprove it. Show me the code paths they agree on and list anything still uncertain. Don't edit the code.

Claude finds the jobs in the repo and writes the workflow in JavaScript. Here's how a run might unfold:

1. **Scan.** Start one OpenCode subagent per job, a few at a time.
2. **Cross-check.** If the scan flags six jobs, start two fresh reviewers for each of those six, not for all 40. Each follows the retry down to the actual request. Does a shared client count it after all?
3. **Report.** Show the paths both reviewers found, with file and line references. Separate disagreements and incomplete checks from cases both reviewers ruled out.

This is a **dynamic workflow**. The script handles the branching and keeps the intermediate results. You don't have to read 40 replies and decide which agents to start next.

<details>
<summary>Example Fleet script and command</summary>

Claude can pass the job paths it found as `args.jobs`. This script uses each CLI's default model and Fleet's read-only mode. To choose a specific model for a step, pass its CLI model ID, for example `agent(prompt, { vendor: 'codex', model: 'gpt-6.1-sol' })`.

```js
// retry-audit.wf.js
const scans = await parallel(args.jobs.map(job => () => agent(
  `Check ${job} for retries that bypass the request limit. Reply with the suspected path and file:line, or exactly CLEAR if ruled out or UNKNOWN if unsure.`,
  { vendor: 'opencode' }
)));

const suspects = [];
const incompleteScans = [];
args.jobs.forEach((job, i) => {
  const scan = scans[i]?.trim();
  if (!scan || scan === 'UNKNOWN') incompleteScans.push(job);
  else if (scan !== 'CLEAR') suspects.push({ job, scan });
});

const checks = await parallel(suspects.flatMap(({ job, scan }) =>
  ['codex', 'copilot'].map(vendor => () => agent(
    `Try to disprove this claim in ${job}: ${scan}\nTrace the shared client too. Start with BYPASS, COUNTED or UNKNOWN, then cite file:line evidence.`,
    { vendor }
  ))
));

return {
  incompleteScans,
  reviews: suspects.map(({ job, scan }, i) => ({
    job, scan, codex: checks[2 * i]?.trim() || 'UNKNOWN', copilot: checks[2 * i + 1]?.trim() || 'UNKNOWN'
  }))
};
```

```sh
fleet workflow retry-audit.wf.js --name retry-audit --cap 4 \
  --args '{"jobs":["src/orders.py","src/inventory.py","src/refunds.py"]}'
```

Replace the sample paths with yours. Claude reads the paired reviews and writes the report. Missing answers belong in the uncertain list. Reviewer agreement is a reason to write a regression test, not proof that the bug exists.

- `agent(prompt, options)` runs one subagent. Options: `vendor`, `model`, `effort`, `sandbox`, `cwd`, `mcp`, `context`, `label`.
- `parallel([...])` runs calls at the same time and waits for all of them.
- `pipeline(items, stage1, stage2)` moves each item through the stages without waiting for the others.
- `log(msg)` reports progress. `--cap` limits how many agents run at once (default 6).
</details>

If the run is interrupted, `fleet resume retry-audit` replays the script. Matching completed calls return their saved answers. Interrupted calls with saved sessions can continue where they stopped. See [examples/](examples/).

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
| Send a follow-up to a running background subagent | yes | queued, may finish before reading it | yes (over ACP) | yes (over ACP, 1.0.107+) |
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

- **`✓ delivered` isn't a read receipt.** Codex queues the message for its next turn. A one-turn background worker can finish without reading it.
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

- [agent-context-kit](https://github.com/rojagtap/agent-context-kit): choose which MCP servers and skills to load in Claude Code and Codex.
- [designmap](https://github.com/rojagtap/designmap): keep track of the low-level design while your agent writes the code.
- [wstool](https://github.com/rojagtap/wstool): group Git worktrees, a feature briefing and progress notes in one folder.
