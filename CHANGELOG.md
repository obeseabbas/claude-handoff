# Changelog

## 1.4.0 — 2026-12-12

- **New: copy the PDF or HTML file itself.** `copy` now works with `html` and `pdf` (`/handoff clean 3 copy pdf`, `/handoff copy html`, with `clean`, `all` and a number of tasks in any order). The saved file is copied to the clipboard as a file attachment, as a file manager's Copy does, so Ctrl+V / Cmd+V in a chat or upload box attaches it. When the PDF falls back to HTML, the HTML file is copied and the message says so.
  - Windows: Windows PowerShell from `%SystemRoot%\System32`, no profile, a fixed .NET-only script, the path in an environment variable. macOS: `/usr/bin/osascript` with a fixed script and the path as a separate argument. Linux: `xclip` or `wl-copy` with a `text/uri-list`.
  - Verified on GitHub's test machines with a real keystroke and a test page: Chrome, Edge and Firefox on Windows; Chrome, Edge, Safari and Firefox on macOS (in Firefox, and rarely Edge, a paste occasionally arrives empty; pasting again works); Chrome and Firefox on Linux (X11). ChatGPT on the web: checked by hand once on Windows 11 (the pasted PDF attached, and all 11 pages were read). Not verified: the ChatGPT desktop apps, Linux on Wayland, Edge on Linux.
  - If copying fails, the export is kept and the reason is given. Text `copy` is unchanged.
- **Security:** on Windows, `copy` with `html` or `pdf` starts one more system program (Windows PowerShell). See [SECURITY.md](SECURITY.md#clipboard-copy) and the 1.4.0 review in [SECURITY_AUDIT.md](SECURITY_AUDIT.md).
- The skill's argument hint is now `[clean] [all | N] [copy] [html | pdf]`.
- Tests: `tests/filecopy-test.js` (no real clipboard) and `tests/filepaste-test.js` (real paste into real browsers, GitHub Actions only).

## 1.3.0 — 2026-12-11

- **New: task ranges.** Add a number to any command to export the latest N tasks instead of only the latest one: `/handoff 3`, `/handoff clean 3`, `/handoff clean 3 copy`, `/handoff clean 5 pdf`, in any word order.
  - A task starts at a prompt you typed (the same rule as before): tool results, notifications, system messages, skill expansions, compaction summaries and earlier `/handoff` commands do not count, and a message Claude reads in the middle of its work (a queued message) belongs to the task it was working on. Built-in commands such as `/model`, `/compact` and `/clear` are never tasks; skill and custom commands you type are.
  - Fewer tasks than asked for: all of them are exported, and the count says so. The count is in the export's header (`Tasks:`), its file name (`_3tasks`) and the message.
  - Only whole numbers from 1 to 9999 written with digits; zero, negatives, decimals, signs, leading zeros, two numbers, and `all` with a number are refused with an explanation.
  - Clean mode's file inventory, report files, subagent reports and image selection cover the whole range.
- Without a number, every command works as in 1.2.0: the 12 text, `copy` and `html` commands are compared with 1.2.0's output in the tests (identical apart from the per-export tag, times and sizes); `pdf` uses the same code path.
- The skill's argument hint is now `[clean] [all | N] [copy | html | pdf]`; the CLI takes `--tasks N`.
- Tests: `tests/tasks-test.js`.

## 1.2.0 — 2026-12-11

- **New: `html` and `pdf`.** Add `html` or `pdf` to any command (`/handoff html`, `/handoff clean all pdf`, …) to export one file with the session's images embedded where they occurred, instead of a `.txt` file. The eight existing commands are unchanged.
  - Images: those you pasted or attached, screenshots and images from tool results, and image files Claude sent you (from the project folder or the current session's scratchpad folder only). Captions give the source, tool, file name, time, size and dimensions. Missing or disallowed files are listed with the reason.
  - Clean mode keeps your images, images Claude sent you, final visual deliverables and the screenshots behind Claude's replies, and reports how many intermediate images it left out.
  - Every image is fully validated (PNG, JPEG, GIF, WebP) and stripped of metadata; size, dimension, count, total and time limits apply.
  - HTML: self-contained, no scripts or external resources, all text escaped, a strict Content Security Policy, print layout with page numbers.
  - PDF: printed by Google Chrome or Chromium from its standard install location (Microsoft Edge only with `HANDOFF_PDF_ALLOW_EDGE=1`), headless, with a temporary empty profile, an allow-listed environment and the browser's network stack blocked. Without a browser, the HTML is saved instead.
  - Every multimedia export warns that images are not redacted.
- **Memory:** transcripts are now read line by line and request bookkeeping records are skipped, so large sessions use far less memory (a synthetic 402 MB session: about 1.5 GB → 0.5 GB peak) in every mode.
- The skill's argument hint is now `[clean] [all] [copy | html | pdf]`.
- **Security:** two fresh AI agents reviewed the image code before release (not a third-party audit). No Critical or High findings; IMG-1 to IMG-7 and FR-1 to FR-6 are fixed, FR-7 is documented (see SECURITY_AUDIT.md). Because of FR-1, Microsoft Edge prints only with `HANDOFF_PDF_ALLOW_EDGE=1`.
- Tests: `tests/media-test.js`; benchmark `tests/media-bench.js`; sample exports in `examples/`. A test watches, at operating-system level, every connection the browser opens while printing.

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
