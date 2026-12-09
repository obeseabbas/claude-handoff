# Changelog

## 1.0.0 — 2026-12-09

First public release.

- **Commands.** `/handoff`, `/handoff all`, `/handoff clean` and `/handoff clean all`, run locally through a `UserPromptSubmit` hook. No model requests and no extra tokens.
- **Full exports.** Every prompt, assistant message, tool call, tool result, diff and subagent transcript, in order and verbatim.
- **Clean exports.**
  - Prompts and assistant text.
  - Final subagent reports, deduplicated per agent by exact content, so none are lost. `SubagentHandback` reports are kept.
  - Subagent model, effort and status.
  - A file inventory.
  - Current report, status and documentation files.
  - The result message shows the original size, the clean size and the reduction.
- **Redaction.** API keys, tokens, private keys, URL passwords, `KEY=value` secrets, all-letter and all-digit passwords, numeric PINs and password flags. Private reasoning is always excluded.
- **Installer.**
  - Works with one command: `npx github:obeseabbas/claude-handoff`.
  - Keeps existing settings and hooks, backs up before changing anything, is idempotent and supports `--uninstall`.
  - On Windows, picks PowerShell syntax when Git Bash isn't installed.
- **Tests.** Redaction, installer and five-subagent fixture tests in CI on Windows, macOS and Linux, plus an optional end-to-end test against a local mock API.
