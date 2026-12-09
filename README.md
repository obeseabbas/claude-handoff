<p align="center">
  <img src="assets/handoff.webp" alt="handoff logo: a developer handing over a code file" width="420">
</p>

<h1 align="center">handoff</h1>

<p align="center"><strong>Your AI already did the work. Don't pay it to repeat itself.</strong></p>

<p align="center">
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue"></a>
  <a href="https://github.com/obeseabbas/claude-handoff/actions/workflows/test.yml"><img alt="Tests" src="https://github.com/obeseabbas/claude-handoff/actions/workflows/test.yml/badge.svg"></a>
  <a href="package.json"><img alt="Dependencies: 0" src="https://img.shields.io/badge/dependencies-0-brightgreen"></a>
  <a href="#how-it-works"><img alt="Extra inference tokens: 0" src="https://img.shields.io/badge/extra%20inference%20tokens-0-black"></a>
</p>

A zero-token Claude Code utility that turns entire development tasks into portable, structured context files. Transfer conversations, subagent reports, decisions and project documentation to ChatGPT, another AI, or your own archives.

**One command. One file. Zero additional inference tokens.**

**94.1% smaller exports** in a real five-agent engineering session, with all five final agent reports preserved.

No summarization. No API calls. No external dependencies. Just your context, ready to go.

---

## Install

You need [Node.js](https://nodejs.org) 18 or newer and Claude Code (the CLI, or the Code tab in Claude Desktop).

```sh
npx github:obeseabbas/claude-handoff
```

To pin a release, add its tag:

```sh
npx github:obeseabbas/claude-handoff#v1.0.1
```

Or from a clone:

```sh
git clone https://github.com/obeseabbas/claude-handoff
node claude-handoff/src/install.js
```

Then **start a new Claude Code session** and type `/handoff`. Claude Code reads hooks when a session starts, so sessions that were already open won't see it.

handoff installs once for your user account, so it works in every project and with every model. The same install covers the Claude Code CLI and the Code tab in Claude Desktop, because both read `~/.claude/settings.json`.

## Commands

| Command | What it exports | Use it for |
|---|---|---|
| `/handoff` | The latest task, complete: every message, tool call, tool result, diff and subagent transcript | A full audit trail of one task |
| `/handoff all` | The whole session, complete | Archiving a session |
| `/handoff clean` | The latest task, compact: prompts, assistant text, final subagent reports, a file inventory and the current report/status/doc files | Handing a task to ChatGPT or another AI |
| `/handoff clean all` | The whole session, compact | Handing over a whole project session |

A *task* starts at the last prompt you typed and runs to the end of Claude's response. Tool results, background notifications, subagent reports and earlier `/handoff` commands never count as the start of a task.

Files are saved as UTF-8 text in a `Claude Handoffs` folder on your Desktop:

```
<project>_<YYYY-MM-DD>_<HH-mm-ss>[_all][_clean].txt
```

When it finishes, Claude Code shows only where the file went and how big it is:

```
UserPromptSubmit operation blocked by hook:
~/Desktop/Claude Handoffs/webapp_2026-12-09_14-02-11_clean.txt
Clean export: 318.1 KB (325,688 bytes)
Original export: 5.3 MB (5,546,854 bytes)
Reduction: 94.1%
```

See [`examples/clean-export.txt`](examples/clean-export.txt) for a complete clean export of a synthetic five-agent task.

## What clean mode keeps

Clean mode only selects; it never rewrites. Every line it keeps is verbatim.

- **Your prompts.**
- **Every main-thread assistant message**, including progress updates, decisions, findings, warnings, blockers and final answers.
- **One-line markers** showing where subagents were launched, reports arrived, background tasks finished and context was compacted.
- **Every subagent's final report**, plus its name, type, requested model, reasoning effort, the models it actually used, timestamps and completion status.
  - Reports are found wherever Claude Code recorded them: `SubagentHandback` calls, agent messages, task notifications and synchronous `Agent` results. If none was delivered, the subagent's last message is used.
  - Copies of the same report are merged. A copy is dropped only when its text matches exactly, ignoring whitespace and Claude Code's fixed `[harness: …]` and `<\` escaping. Reports that differ are all kept, so none are lost.
- **A file inventory** listing what was created, modified or deleted, taken from Write/Edit calls and checked against the disk.
- **The current contents of report and documentation files** written during the task, plus the project's status and documentation files: `README`, `CLAUDE.md`, `STATUS`, `CHANGELOG`, `TODO`, `ROADMAP` and similar. Identical files appear once.

It leaves out:
- raw tool calls and results (except ones that carry a final subagent report)
- intermediate source code
- terminal output and diffs
- the subagents' working transcripts
- compaction summaries
- harness bookkeeping and private reasoning

## Benchmark

These are measurements from real Claude Code sessions, not a guarantee. The reduction depends on how much of a session is tool output.

| Session | Full export | Clean export | Reduction |
|---|---|---|---|
| One real five-agent engineering task | 5.3 MB (5,546,854 bytes, 92,031 lines) | 318 KB (325,688 bytes, ~3,850 lines) | **94.1%** |

All five final agent reports were kept verbatim in the five-agent task. That task's full export was about 87% raw tool calls and results, which is exactly what clean mode drops.

Very small tasks can produce a clean file *larger* than the full one, because clean mode also attaches the project's status and documentation files. When that happens, handoff says so instead of showing a reduction.

## How it works

```
you type /handoff
      │
      ▼
UserPromptSubmit hook ──► node ~/.claude/hooks/handoff/handoff.js
      │                       reads the session's JSONL transcript
      │                       (plus subagent transcripts)
      │                       writes one .txt file
      ▼
hook answers {"decision": "block"} ──► the prompt never reaches the model
```

- **The hook.** Claude Code passes every prompt to `UserPromptSubmit` hooks before sending anything to the model. handoff's hook exits silently, in about a tenth of a second, for anything that isn't `/handoff`, so your normal prompts are untouched. For `/handoff` it does the export locally and returns `decision: block`, so no model request is made and no tokens are spent.
- **The blocked-prompt label.** Claude Code always prefixes a hook's block message with *"UserPromptSubmit operation blocked by hook"*. In this case it means "handled locally". Hooks have no way to change that label.
- **The `/` menu entry.** The installer also adds a tiny `handoff` skill, so `/handoff` shows up in the `/` menu. The hook intercepts the command before the skill expands. The skill's text only reaches a model if the hook is missing, and it then just says the hook isn't active.
- **Where things are installed:**
  - `~/.claude/hooks/handoff/handoff.js` and `clean.js` (Node standard library only)
  - two hook entries in `~/.claude/settings.json`: `UserPromptSubmit`, and `UserPromptExpansion` with matcher `handoff`
  - `~/.claude/skills/handoff/SKILL.md`

  `CLAUDE_CONFIG_DIR` is respected.
- **Your settings are preserved.**
  - The installer adds its two hook entries and changes nothing else.
  - It writes a timestamped backup (`settings.json.bak-handoff-…`) before every change.
  - It refuses to touch a `settings.json` that isn't valid JSON.
  - Re-running it is safe and never duplicates anything.

## Privacy and redaction

handoff never makes network requests. Exports stay on your machine until you share them.

**Every mode leaves out:**
- private reasoning (thinking) blocks
- harness metadata: environment snapshots, API bookkeeping and system reminders

**Credentials are replaced with `[REDACTED]` by pattern:**
- API keys: Anthropic, OpenAI, GitHub, GitLab, AWS, Slack, Google, Stripe and npm
- JWTs, `Bearer` tokens and private-key blocks
- passwords inside URLs
- `KEY=value` and `"key": "value"` secrets
- password-type values, including all-letter and all-digit ones (`password: hunter`, `DB_PASS=letmein`)
- numeric PINs
- `--password` / `-Password` / `mysql -p…` flags

**Limitations:**
- Redaction is pattern-based. It cannot recognise a secret that has no recognisable shape or label, such as a random string pasted on its own line.
- It errs on the side of redacting, so you may occasionally see harmless values replaced.
- **Read an export before you share it.** It contains your code, file paths and conversation.

## Platforms

| Platform | Status |
|---|---|
| Windows 11, Claude Code CLI and Claude Desktop (Code tab) | **Tested.** Real sessions, plus end-to-end runs with real Claude Code against a local mock API |
| Windows, macOS and Linux: exporter, clean mode, redaction, installer | **Tested in CI** (GitHub Actions) on all three platforms with Node 20 and 22 |
| macOS and Linux with a real Claude Code session | **Expected to work, not yet verified.** Same hook mechanism and file layout. Reports welcome |

The Desktop folder is found from the Windows shell-folder setting, from `xdg-user-dir` on Linux, or as `~/Desktop`. If there is no Desktop folder, the home folder is used. Set `HANDOFF_OUT_DIR` to save somewhere else.

Claude Code's transcript format is internal and can change between releases. handoff was built against Claude Code 2.1.3xx. If an update changes the format, exports may miss content until handoff is updated, so please open an issue.

## Uninstall

```sh
npx github:obeseabbas/claude-handoff --uninstall
```

Or, from a clone: `node src/install.js --uninstall`.

This removes the hook entries, the scripts and the skill, and leaves every other setting as it was. Exports already on your Desktop are not deleted.

## Tests

```sh
npm test
```

There are no dependencies to install. The suite runs three tests:

- **`tests/redact-test.js`:** what must be redacted and what must be left alone.
- **`tests/install-test.js`:** installs into a temporary config folder that already has user settings and other hooks, then checks they survive install, reinstall and uninstall unchanged.
- **`tests/clean-test.js`:** a synthetic five-subagent session run through the hook entry point, covering all four commands. It includes duplicate and missing agent messages, a failed agent, an agent that reports twice, code edits, terminal output, a compaction summary and test passwords.

There is also an optional end-to-end test, `tests/run-test.sh`. It needs the `claude` CLI and bash. It drives real Claude Code sessions against `tests/mock-api.js`, a local stand-in for the Anthropic API that counts requests, and checks that all four commands make **zero** model requests.

You can also export any transcript directly:

```sh
node src/handoff.js --transcript <session.jsonl> [--all] [--clean] [--cwd <project dir>] [--out <dir>]
```

## Contributing

Issues and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md). To report a security problem, see [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
