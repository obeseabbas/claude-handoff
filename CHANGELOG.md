# Changelog

## 1.1.0 — 2026-12-11

- **New: `copy`.** Add `copy` to any command (`/handoff copy`, `/handoff all copy`, `/handoff clean copy`, `/handoff clean all copy`) to also copy the saved export's full, redacted text to the clipboard. It is off unless you ask for it. The file is saved exactly as before; if copying fails, it is still saved and a warning says why.
  - Windows uses `%SystemRoot%\System32\clip.exe`, macOS `/usr/bin/pbcopy`, Linux `wl-copy`, `xclip` or `xsel` from fixed system folders only. Each is run by absolute path, gets the text on standard input, and never through a shell. The clipboard is never read.
  - On Windows every line break becomes CRLF on the clipboard.
  - README and SECURITY.md describe clipboard history and sync risks.
- The skill's argument hint is now `[clean] [all] [copy]`, and the usage message mentions `copy`.
- Tests: `tests/clipboard-test.js`.

## 1.0.2 — 2026-12-10

A security release. It fixes the findings of an AI-assisted security review of 1.0.1; [SECURITY_AUDIT.md](SECURITY_AUDIT.md) has the full register. Upgrade by running the installer again. The four commands are unchanged. The export format changes slightly: marker lines end with a per-export tag, a `Markers:` header line explains it, home paths show as `~`, task-mode full exports show a one-line marker instead of the compaction summary, unknown content blocks become a one-line note, and the results of reading credentials files become a note.

- **Security (High), Windows:** the Desktop lookup now runs `reg.exe` by absolute path. 1.0.0 and 1.0.1 looked for it in the current folder first, so a `reg.exe` planted in a project folder could run when the exporter was launched directly from that folder. On Linux, `user-dirs.dirs` is now read instead of running `xdg-user-dir`.
- **Security (High):** redaction covers many more credential formats, including JSON-escaped values. When Claude reads a credentials-style file (`.env`, `.npmrc`, `.netrc`, `secrets.yml`, SSH keys…) with the Read, Edit or Grep tool or names it in a shell command, or prints environment variables, that result is replaced with a note (best effort: other ways are only pattern-redacted).
- **Security:** exports read files only inside the project folder:
  - only files that were written successfully
  - no symbolic links, no network or device paths
  - nothing from Claude's own config and memory folders
  - nothing with a credential-like name

  Clean mode auto-includes status and documentation files only in a git project.
- **Security:** every real section marker ends with a random per-export tag, and redaction runs on each section's content separately, so file or tool content can neither pose as a marker nor erase or merge with one. Notifications and agent messages are read only from their envelope; tags quoted inside a subagent's result are kept as text. Home-folder paths are shown as `~`, also in JSON-escaped and Git Bash form. On macOS and Linux, exports are private to the user (`0600`).
- **Security, installer:**
  - It never overwrites or deletes a `handoff` skill or hook folder it didn't create. Uninstall removes only its own files.
  - Hook entries use exec form, so no shell parses them. `/handoff` is blocked, not sent to the model, if the hook fails to start or times out (when hooks are disabled altogether, Claude Code cannot run it).
  - It keeps symlinked settings and their permissions, writes byte-exact backups, and refuses invalid settings, unknown arguments and a relative `CLAUDE_CONFIG_DIR`.
- **Robustness:**
  - Every redaction pattern and parser is bounded, so crafted input can no longer push an export past the hook timeout.
  - Malformed transcript lines are skipped instead of aborting.
  - Concurrent exports get distinct names.
  - A prompt such as `/handoff:x` is no longer dropped from exports.
- **Messages:**
  - A warning when the output folder looks cloud-synced.
  - The skill text no longer guesses why the hook didn't run.
  - A usage error no longer hides the text you typed.
- **CI and docs:**
  - CI actions are pinned to commit SHAs, and Dependabot is set up.
  - New security regression suite: `tests/security-test.js`.
  - The end-to-end test uses a throwaway config folder.
  - Rewritten SECURITY.md, a new Security & Privacy section in the README, and SECURITY_AUDIT.md.

## 1.0.1 — 2026-12-10

- **Fix (Windows):** clean mode's file inventory now recognises deleted files under Windows 8.3 short-name folders such as `C:\PROGRA~1\`. A `~` inside a path was mistaken for home-folder expansion. Only a leading `~` is skipped now. Found by the Windows CI run; a regression check was added.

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
