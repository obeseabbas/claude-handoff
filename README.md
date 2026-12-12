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

**New in 1.4: paste the PDF straight into ChatGPT.** `/handoff clean 3 copy pdf` saves the PDF and copies **the file itself** to the clipboard: switch to ChatGPT and press Ctrl+V to attach it. See [Copying a PDF or HTML file](#copying-a-pdf-or-html-file-as-an-attachment).

**New in 1.2: images in the same file.** `/handoff pdf` and `/handoff html` export the task **with its screenshots, diagrams and pictures embedded where they happened**, so ChatGPT gets text and images in one upload. See [Multimedia exports](#multimedia-exports-images-in-one-file).

**94.1% smaller exports** in a real five-agent engineering session, with all five final agent reports preserved.

No summarization. No API calls. No external dependencies. Just your context, ready to go.

---

## Install

You need [Node.js](https://nodejs.org) 18 or newer and Claude Code 2.1.299 or newer (the CLI, or the Code tab in Claude Desktop).

> **Warning:** the npm package called `claude-handoff` (`npx claude-handoff`, `npm i -g claude-handoff`) is a **different, unrelated project, not ours**. This one installs only from GitHub, with the `github:` prefix shown here.

There are three ways to install, from most convenient to most careful:

**1. Convenient: the latest version from GitHub.**

```sh
npx github:obeseabbas/claude-handoff
```

**2. Immutable: a release's full commit SHA.** A tag or branch can be moved; a full commit SHA always names the same code. Each release page lists its SHA and the exact command. For 1.3.0:

```sh
npx github:obeseabbas/claude-handoff#c580f446dae2fd9b250177edb5874aa432fdbc7a
```

**3. Inspect before you install.** Download, read and check the source, then run the installer yourself. See [Inspecting before you install](#inspecting-before-you-install).

**Network use.** Installing with `npx` downloads the repository from GitHub. The installer itself, the hook and every export run locally: handoff makes no network requests and no model requests. With `pdf`, an installed browser prints the file with its network requests blocked, within the limits described under [Multimedia exports](#multimedia-exports-images-in-one-file).

Then type `/handoff` in Claude Code. If an already-open session doesn't recognise it, start a new session.

handoff installs once for your user account, so it works in every project and with every model. The same install covers the Claude Code CLI and the Code tab in Claude Desktop, because both read `~/.claude/settings.json`.

## Commands

| Command | What it exports | Use it for |
|---|---|---|
| `/handoff` | The latest task, complete: every message, tool call, tool result, diff and subagent transcript | A full audit trail of one task |
| `/handoff all` | The whole session, complete | Archiving a session |
| `/handoff clean` | The latest task, compact: prompts, assistant text, final subagent reports, a file inventory and the current report/status/doc files | Handing a task to ChatGPT or another AI |
| `/handoff clean all` | The whole session, compact | Handing over a whole project session |

**More than one task (optional).** Add a number to export the latest N tasks: `/handoff 3`, `/handoff clean 3`, `/handoff clean 3 copy`, `/handoff clean 5 pdf`. The words and the number can be in any order.

- The export starts at the Nth most recent prompt you typed and runs to the end, in order: every prompt, reply, tool call, subagent report, file and image the chosen mode keeps for that range. Clean mode's file inventory, report files and image selection cover the whole range.
- Only prompts you typed count as tasks. Tool results, subagent and background-task notifications, system messages, skill expansions, compaction summaries, built-in commands such as `/model`, `/compact` and `/clear`, and earlier `/handoff` commands do not; a skill or custom command you type does. A message Claude reads in the middle of its work (a queued message) belongs to the task it was working on, so it is never counted twice; a message sent after Claude finished is a new task.
- A subagent launched before the range that reports inside it: its report is included (clean and full); its working transcript is included only when it was launched inside the range, as with `/handoff`.
- If the session has fewer than N tasks, you get all of them, and the export and the message say how many (`Tasks: 2 of 5 requested (only 2 in this session)`). The file name carries the number of tasks actually exported (`…_3tasks_clean.txt`).
- The number must be a whole number from 1 to 9999, written with digits. Refused, with an explanation: `0`, negative numbers, decimals, `+3`, `03`, two numbers (`/handoff 2 3`), and `all` with a number (`/handoff all 3`: `all` already means every task). Without a number, every command works exactly as before.
- A number works with `clean`, `copy`, `html` and `pdf`, in any order: `/handoff 2`, `/handoff 3 clean`, `/handoff clean 3 copy`, `/handoff html 4`, `/handoff clean 5 pdf`. The same limits apply as without a number: redaction is pattern-based and can miss secrets, images are not redacted, and the clipboard and PDF limits below are unchanged. A longer range simply contains more of them, so check the export before you share it.

**Copying to the clipboard (optional).** Add `copy` to any command to also copy the saved export to the clipboard, ready to paste: `/handoff copy`, `/handoff all copy`, `/handoff clean copy`, `/handoff clean all copy`. The file is saved exactly as without `copy`; then its full text (already redacted) is copied. With `html` or `pdf`, the file itself is copied instead, ready to paste as an attachment (see [Copying a PDF or HTML file](#copying-a-pdf-or-html-file-as-an-attachment)). Nothing is copied unless you add `copy`, and handoff never reads what is on your clipboard. If copying fails, the file is still saved and the message says why:

| System | Program used | Notes |
|---|---|---|
| Windows | `%SystemRoot%\System32\clip.exe` | Every line break becomes a Windows line break (CRLF) on the clipboard; the text is otherwise identical. |
| macOS | `/usr/bin/pbcopy` | |
| Linux (Wayland) | `wl-copy` (package `wl-clipboard`) | Needs a graphical session. |
| Linux (X11) | `xclip`, or else `xsel` | Needs a graphical session. |

On Linux, the program must be installed in `/usr/bin`, `/bin`, `/usr/local/bin` or `/run/current-system/sw/bin`, owned by root and not writable by others; handoff never looks for it in `PATH` or the project folder. In WSL or over SSH without a graphical session there is usually no clipboard, and you get a warning instead. Over SSH with X11 forwarding, the export is copied to the clipboard of the computer you connected from.

> **Clipboard privacy.** Once copied, the export is outside handoff's control. Clipboard history (Windows **Win+V**, clipboard managers on Linux and macOS) can keep it after you paste, and clipboard sync (Windows cloud clipboard, Apple Universal Clipboard, some clipboard managers) can send it to your other devices or a cloud service. Other programs running as you can read the clipboard, and on X11 so can any program with access to your display. Redaction is pattern-based, so read the export before you paste it anywhere.

### Multimedia exports: images in one file

Add `html` or `pdf` to any command to get **one file with the session's images in it**, instead of a `.txt` file plus separate pictures:

| Command | What you get |
|---|---|
| `/handoff html`, `/handoff all html` | Full export as one self-contained `.html` file, images embedded where they occurred |
| `/handoff clean html`, `/handoff clean all html` | Clean export as `.html`, with a selection of images (below) |
| `/handoff pdf`, `/handoff all pdf`, `/handoff clean pdf`, `/handoff clean all pdf` | The same, printed to a `.pdf` by a browser already installed on your computer |

- **Which images.** Images you pasted or attached; screenshots and images Claude viewed with its tools (full modes); and files Claude sent you with SendUserFile. Each has a caption: what it is, which tool produced it, the file name, the time, its size and dimensions, and where the bytes came from.
  - Images stored in the transcript are used as Claude saw them. A file Claude sent you is not stored in the transcript: handoff uses the copy Claude viewed if there is one, otherwise the file as it is on disk now, labelled as such. It reads such files only from the project folder and from the **current session's** scratchpad folder, with the same protections as other files. A file that has gone, or is anywhere else, is listed as unavailable with the reason.
  - Repeated images are embedded once; later repeats link to the first.
- **Clean mode** keeps your images, images Claude sent you, final visual deliverables (the last view of an image file the session created or changed), and the screenshots behind Claude's replies (the last screenshot before a reply, if nothing changed the page in between; at most 8, plus one per subagent). Other screenshots are left out, and the message says how many.
- **Browser requirements for PDF.** handoff prints with **Google Chrome or Chromium** already installed on your computer. Nothing is downloaded or installed, and `html` needs no browser at all. **Microsoft Edge is used only if you set the environment variable `HANDOFF_PDF_ALLOW_EDGE=1`**: on Windows, Edge's built-in Microsoft account sign-in was seen connecting to Microsoft while printing, by a route handoff cannot block. Brave is not used (it did not finish printing in testing).

  | Platform | Browsers it uses (first found) | Where they must be installed |
  |---|---|---|
  | Windows | Chrome, Chromium (Edge with the opt-in) | `Program Files` or `Program Files (x86)` on the system drive. Per-user installs in `AppData` are not used |
  | macOS | Chrome, Chromium (Edge with the opt-in) | `/Applications` |
  | Linux | Chrome, Chromium (Edge with the opt-in) | The distribution's or vendor's package folders (`/usr/bin`, `/bin`, `/usr/local/bin`, `/opt/google/chrome`, `/opt/microsoft/msedge`, NixOS `/run/current-system/sw/bin`); the program and the folders above it must be owned by root and not writable by other users. Snap, Flatpak and per-user installs are not used |

  The browser runs headless with a new empty profile (none of your browsing data, cookies, sign-ins or extensions), only the environment variables it needs, and its sandbox on. Requests made through the browser's network stack are made to fail: every host name and IP address resolves to nothing and traffic must go through a closed local proxy. A test watches, at operating-system level, every connection the browser opens while printing: with Chrome there are none. The flags cannot block parts of a browser that use the operating system's networking (Edge's sign-in, hence the opt-in) or local-network discovery (mDNS). handoff deletes the temporary profile and files afterwards.
- **HTML fallback.** If no suitable browser is found (including when Edge is the only one and you have not opted in), the browser fails (for example, a Chromium on Linux that cannot start its sandbox; handoff never turns the sandbox off), or printing would not finish within Claude Code's 60-second hook limit, you get the `.html` export instead and the message says why. Open it in any browser and choose **Print → Save as PDF**: the print layout is built for this.
- **For ChatGPT, prefer PDF.** A PDF carries the images as pictures and its text is searchable; ChatGPT answered questions about the sample PDFs' images correctly. An HTML file may be read as text only (the images then become unreadable base64).
- **The count at the end** of the file and in the message says how many unique images are embedded, how many references repeat an image shown earlier (embedded once and linked), how many intermediate images clean mode omitted, and how many were unavailable.

> **Images are not redacted.** Text that looks like a credential is redacted, but images are embedded as they are: redaction works on text and cannot see inside pictures. Screenshots can show passwords, API keys, tokens, emails, names, other open windows or anything else that was on screen. Every HTML and PDF export says so at the top, and so does the message. Look through every image before you share the file. (Metadata such as EXIF, GPS and comments is removed from embedded images.)

### Copying a PDF or HTML file as an attachment

Add `copy` to an `html` or `pdf` command to copy **the saved file itself** to the clipboard, the way **Copy** in File Explorer or Finder does. Then press **Ctrl+V** (**Cmd+V** on a Mac) in a chat or an upload box to attach it:

```
/handoff clean 3 copy pdf      /handoff copy pdf      /handoff clean all copy html
```

- **What is copied:** a reference to the saved file, not its text and not its path as text. The file is saved exactly as without `copy`. The words, `clean`, `all` and a number of tasks can be in any order.
- **Keep the file until you have pasted it.** The clipboard points to the file on disk: if you move or delete it first, there is nothing to paste, and if someone else can write to the export folder they could swap it, so keep `HANDOFF_OUT_DIR` private (the default Desktop folder is).
- **Pasted into a text box** instead of an upload, on Linux (and possibly macOS) you get the file's path, which includes your user name. On Windows, text boxes ignore it.
- **If the PDF falls back to HTML,** the HTML file is copied, and the message says so: `Copied the HTML file to the clipboard (…). This is the HTML file, because the PDF was not created.`
- **If copying fails,** the file is still saved and the message starts with `Warning: NOT copied to the clipboard:` and gives the reason.

| System | How the file is copied | Notes |
|---|---|---|
| Windows | `%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe` (Windows PowerShell, built into Windows) | A fixed script puts a file-drop list on the clipboard. A system policy that restricts PowerShell (Constrained Language Mode, AppLocker, WDAC) makes it fail with a message; handoff never works around it. |
| macOS | `/usr/bin/osascript` | A fixed script writes the file's URL to the pasteboard. |
| Linux (X11) | `xclip` | The file's `file://` address as a `text/uri-list`. `xsel` cannot copy files. |
| Linux (Wayland) | `wl-copy` | The same; **not yet verified with a browser** (see below). |

**Where pasting the file has been verified.** On GitHub's test machines, handoff's own copy was followed by a real Ctrl+V / Cmd+V from the operating system into a test page, which received the file itself (name, type, size and contents; no path and no text), with Unicode, spaces and shell symbols in the path and a 20 MB file:

| Browser | Windows 11 | macOS | Linux (X11) |
|---|---|---|---|
| Chrome | ✅ | ✅ | ✅ |
| Edge | ✅ | ✅ (rarely a paste arrives empty: 1 in 24 in tests; press Cmd+V again) | not verified |
| Firefox | ✅ | ✅ (occasionally a paste arrives empty: 1 to 2 in 24 in tests; press Cmd+V again) | ✅ |
| Safari | — | ✅ | — |

These results come from automated tests on a few machines, not a guarantee: browser updates and system settings can change how a pasted file is handled. If a paste does not attach the file, press Ctrl+V / Cmd+V again, or drag the saved file into the chat.

**ChatGPT on the web:** checked by hand once, on Windows 11: `/handoff clean 3 copy pdf`, then Ctrl+V in ChatGPT's message box attached the PDF, and ChatGPT read all 11 pages. Automated tests cannot sign in to ChatGPT, so this is not re-checked on every change, or on macOS or Linux.

**Not verified:**
- **The ChatGPT desktop apps** and other non-browser apps.
- **Linux on Wayland** (`wl-copy`): the clipboard contents are checked, but pasting into a browser is not. **Edge on Linux**: it does not open a window on the test machine.
- Other websites accept pasted files only if they were built to.

[`examples/sample-full.pdf`](examples/sample-full.pdf) and [`examples/sample-clean.pdf`](examples/sample-clean.pdf), with their `.html` versions, are exports of a synthetic session with a wireframe, screenshots, a diagram and a chart.

A *task* starts at the last prompt you typed and runs to the end of Claude's response. Tool results, background notifications, subagent reports and earlier `/handoff` commands never count as the start of a task.

Files are saved as UTF-8 text in a `Claude Handoffs` folder on your Desktop:

```
<project>_<YYYY-MM-DD>_<HH-mm-ss>[_all][_clean].txt   (.html or .pdf with html or pdf)
```

When it finishes, Claude Code shows only where the file went and how big it is:

```
UserPromptSubmit operation blocked by hook:
~/Desktop/Claude Handoffs/webapp_2026-12-09_14-02-11_clean.txt
Clean export: 318.1 KB (325,688 bytes)
Original export: 5.3 MB (5,546,854 bytes)
Reduction: 94.1%
```

With a number of tasks, the line after the file name says how many tasks were exported (`Tasks: 3 (the latest 3)`, or `Tasks: 2 of 5 requested (only 2 in this session)`). With `copy`, one more line says `Copied to the clipboard (…)` (with `html` or `pdf`: `Copied the PDF file to the clipboard (…)` or `Copied the HTML file …`), or starts with `Warning: NOT copied to the clipboard:` and gives the reason. With `html` or `pdf`, the message gives the size, the number of images embedded, repeated, unavailable and left out, whether the PDF was printed, and the image warning.

See [`examples/clean-export.txt`](examples/clean-export.txt) for a complete clean export of a synthetic five-agent task.

## What clean mode keeps

Clean mode only selects; it never rewrites. Every line it keeps is verbatim.

- **Your prompts**, and any `!` shell commands you ran, with their output.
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
- terminal output from Claude's tools, and diffs (your own `!` commands and their output are kept)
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
- **The `/` menu entry.** The installer also adds a tiny `handoff` skill, so `/handoff` shows up in the `/` menu. The hook intercepts the command before the skill expands. If the hook cannot start or times out, the `/handoff` command is blocked rather than sent on. Only when hooks are not running at all (turned off by `disableAllHooks` or organisation policy, `--bare`/`--safe-mode`, an untrusted folder, or handoff not installed) does the skill's one-paragraph text reach the model as an ordinary request. It then says nothing was exported.
- **Every project.** handoff is installed for your user account, so `/handoff` means this command in every project. That includes projects that define their own `handoff` skill or command.

## Security & Privacy

This is a summary. [SECURITY.md](SECURITY.md) has the details, and [SECURITY_AUDIT.md](SECURITY_AUDIT.md) has the latest audit, an AI-assisted review rather than an independent penetration test.

**What installing changes.** All paths below are under your Claude config folder: `~/.claude`, or `CLAUDE_CONFIG_DIR`.

| Path | Change |
|---|---|
| `settings.json` | Two hook entries are added: `UserPromptSubmit`, and `UserPromptExpansion` with matcher `handoff`. No other setting changes; the file is rewritten as 2-space JSON. A byte-exact backup, `settings.json.bak-handoff-<time>`, is written first. |
| `hooks/handoff/` | `handoff.js`, `clean.js`, `media.js`, and `.handoff-manifest.json` (SHA-256 hashes of the installed files, used to recognise handoff's unchanged files) |
| `skills/handoff/SKILL.md` | The `/` menu entry |

The installer:
- needs no administrator rights, installs no dependencies and makes no network requests
- refuses to overwrite a `handoff` skill or hook folder that it didn't create, or a handoff file you have edited
- refuses an unexpected or invalid `settings.json`

**What the hook does, and why.** Claude Code passes every prompt you type to the hook, because that is the only way to catch `/handoff` before it reaches the model. For any other prompt the hook exits within about a tenth of a second, without writing, logging or sending anything.

**What an export reads and writes:**
- **Reads:** the current session's transcript and its subagent transcripts.
  - Full modes also read the current contents of report files (`.md`, `.txt`, `.json`, `.yaml`, `.log`, …) that the session wrote successfully, or sent to you, inside the project folder.
  - Clean modes also read the project's README and status files, but only in a git project.
  - Files outside the project, linked files, hard-linked files, network paths, Claude's own config and memory folders, and files with credential-like names are listed, never read.
  - With `html` or `pdf`: images stored in the transcript, and image files Claude sent you, read only from the project folder or the current session's scratchpad folder (located from the session id, never from a path in the transcript). Images must be valid PNG, JPEG, GIF or WebP within size limits; SVG and PDF attachments are never embedded.
- **Writes:** one new `.txt` (or `.html` / `.pdf`) file in `Desktop/Claude Handoffs` (or `HANDOFF_OUT_DIR`). On macOS and Linux it is readable only by you. It never overwrites an existing file.

**What each mode includes:** see [Commands](#commands) and [What clean mode keeps](#what-clean-mode-keeps). Full modes include tool output verbatim. That covers command output, file contents Claude read, and web pages it fetched.

**No network.** Exports make no network requests and no model requests. They start no other programs, with three exceptions, all run by absolute path and never through a shell: on Windows, unless `HANDOFF_OUT_DIR` is set, each export reads the Desktop location from the registry with `reg.exe`; with `copy`, the system clipboard program receives the export on its standard input (with `html` or `pdf`, the saved file's path instead: Windows PowerShell on Windows, `osascript` on macOS, `xclip` or `wl-copy` on Linux); and with `pdf`, a browser from its standard install location prints the export, with a temporary empty profile and every request made through the browser's own network stack made to fail (tested at operating-system level: with Chrome the browser opens no connection; Microsoft Edge is used only on request, because its Microsoft account sign-in can connect to Microsoft). HTML exports contain no scripts and no external references, and a Content Security Policy blocks anything but the embedded images and the page's own style.

**Redaction has limits.** Known credential formats are replaced with `[REDACTED]`:
- provider API keys and tokens
- JWTs, `Bearer`/`Basic`/`Token` authorization values, cookies, private keys and URL passwords
- `KEY=value` and `"key": "value"` secrets, including in JSON-escaped text
- password flags and connection strings

When Claude reads a file with a credentials-style name (`.env`, `.npmrc`, `.netrc`, `credentials`, `secrets.yml`, SSH keys, …) with the Read, Edit or Grep tool or names it in a shell command, or dumps environment variables, that result is replaced with a note. This is a list of common cases, not a guarantee: other ways of reading such files are only pattern-redacted. Redaction is pattern matching, so it **will miss** some secrets:
- secrets with no label or known shape
- secrets split across lines, or with the value on the next line (`password:` then the value on its own line)
- secrets disguised with look-alike characters

**Read an export before you share it.**

**Where your exports go.** If your Desktop is synced by OneDrive, iCloud, Dropbox or Google Drive, exports are uploaded with it. handoff warns when it detects this. Set `HANDOFF_OUT_DIR` to a local folder to avoid it. Exports are not removed when Claude Code deletes old transcripts.

**Pasting an export into another AI.** An export contains text that came from outside your conversation: web pages, tool output and repository files. Some of it may be written to manipulate an AI that reads it (prompt injection). handoff ends each real section marker with a random per-export code, which the export's header names. A line that looks like a marker but lacks the code did not come from handoff. This makes forged structure easier to spot; it does not make the content inside a section trustworthy. Treat the export as untrusted input, and don't give an AI that reads it tools it could misuse.

### Inspecting before you install

Nothing below runs any downloaded code until the last step.

1. **Download** the release at its full commit SHA (from the release page), with git or as an archive:

   ```sh
   git clone https://github.com/obeseabbas/claude-handoff
   cd claude-handoff
   git checkout <full commit SHA>
   git log -1 --format=%H       # must print the same SHA
   ```

   Without git, download `https://github.com/obeseabbas/claude-handoff/archive/<full commit SHA>.zip` and unpack it.

2. **Read** `src/install.js`, `src/handoff.js`, `src/clean.js` and `src/media.js`. They use only Node's standard library; there are no dependencies.

3. **Verify the checksums** against `SHA256SUMS.txt` on the release page:

   ```sh
   sha256sum src/*.js           # Linux, Git Bash
   shasum -a 256 src/*.js       # macOS
   ```

   ```powershell
   Get-FileHash src\*.js -Algorithm SHA256   # Windows PowerShell
   ```

4. **Optionally test** with `npm test`. The tests use only temporary folders and synthetic data.

5. **Install** with `node src/install.js`. After installing, `hooks/handoff/.handoff-manifest.json` in your Claude config folder holds the hashes of what was installed.

### Reporting a vulnerability

Please report it privately. See [SECURITY.md](SECURITY.md).

## Platforms

| Platform | Status |
|---|---|
| Windows 11, Claude Code CLI and Claude Desktop (Code tab) | **Tested.** Real sessions, plus end-to-end runs with real Claude Code against a local mock API |
| Windows, macOS and Linux: exporter, clean mode, redaction, installer | **Tested in CI** (GitHub Actions) on all three platforms with Node 20 and 22 |
| macOS and Linux with a real Claude Code session | **Expected to work, not yet verified.** Same hook mechanism and file layout. Reports welcome |
| PDF printing | **Tested in CI** with Google Chrome on Windows, macOS and Linux, and locally with Chrome on Windows 11 |

The Desktop folder is found from the Windows shell-folder setting, from `~/.config/user-dirs.dirs` on Linux, or as `~/Desktop`. If there is no Desktop folder, the home folder is used. Set `HANDOFF_OUT_DIR` to save somewhere else.

Claude Code's transcript format is internal and can change between releases. handoff was built against Claude Code 2.1.3xx. If an update changes the format, exports may miss content until handoff is updated, so please open an issue.

## Uninstall

```sh
npx github:obeseabbas/claude-handoff --uninstall
```

Or, from a clone: `node src/install.js --uninstall`.

This removes handoff's two hook entries, its scripts and its skill, and leaves every other setting as it was. Any file you added to those folders yourself is kept and listed. Exports already on your Desktop are not deleted, and neither are the `settings.json.bak-handoff-…` backups. Delete those yourself if you no longer need them.

## Tests

```sh
npm test
```

There are no dependencies to install. Every test runs in temporary folders with synthetic data, never in your real Claude config. The suite runs six tests:

- **`tests/redact-test.js`:** what must be redacted and what must be left alone.
- **`tests/install-test.js`:** installs into a temporary config folder that already has user settings and other hooks, then checks they survive install, reinstall and uninstall unchanged.
- **`tests/clean-test.js`:** a synthetic five-subagent session run through the hook entry point, covering all four commands. It includes duplicate and missing agent messages, a failed agent, an agent that reports twice, code edits, terminal output, a compaction summary and test passwords.
- **`tests/security-test.js`:** regression checks for the findings in [SECURITY_AUDIT.md](SECURITY_AUDIT.md) (the register says which test covers which finding). Among them:
  - file-access limits, network paths, links and the redaction corpus
  - forged markers, malformed and adversarial input, and concurrent exports
  - installer ownership, failure and rollback
  - a check that no network, socket or child process is used during exports
- **`tests/clipboard-test.js`:** the `copy` option: the parser, that nothing is started without `copy`, that the saved file's exact text reaches one trusted program by stdin with no shell, the failure warnings, and that a program planted in the project or `PATH` is never used. A preload stands in for the clipboard program, so the tests never touch your clipboard. `HANDOFF_TEST_REAL_CLIPBOARD=1` adds a real round trip on Windows and macOS (it overwrites your clipboard).
- **`tests/filecopy-test.js`:** `copy` with `html` and `pdf`: the parser, that exactly the saved file (the HTML one when the PDF falls back) reaches one fixed system program, only as data (an environment variable, a separate argument or standard input), never as part of a script or command line; Unicode, spaces and shell symbols in the path; a large export; deleted, relative and network paths; failing, missing and timed-out programs; planted programs; and unchanged text `copy`. A preload stands in for the programs, so the tests never touch your clipboard.
- **`tests/filepaste-test.js`** (GitHub Actions only, because it overwrites the clipboard): handoff's own copy, then a real Ctrl+V / Cmd+V into Chrome, Edge, Firefox and Safari on Windows, macOS and Linux, checking the page receives the file itself.
- **`tests/media-test.js`:** the `html` and `pdf` exports of a synthetic session with every image source and hostile cases: image validation (malformed, truncated, polyglot and oversized images, 3,000 random mutations), metadata removal, HTML escaping and the allowed markup, the Content Security Policy, file access limits and links, the scratchpad rules, clean-mode selection, the unchanged text commands, and, where a browser is installed, the PDF and a check that printing makes no network connection.

`node tests/media-bench.js` builds a synthetic 402 MB session with 836 images (shaped like the largest session we have seen) and times every multimedia command against the hook's 60-second limit.

There is also an optional end-to-end test, `tests/run-test.sh`. It needs the `claude` CLI and bash. It installs the working tree into a throwaway Claude config folder. It then drives real Claude Code sessions against `tests/mock-api.js`, a local stand-in for the Anthropic API that counts requests, and checks that all four commands make **zero** model requests.

You can also export any transcript directly:

```sh
node src/handoff.js --transcript <session.jsonl> [--all | --tasks N] [--clean] [--html | --pdf] [--cwd <project dir>] [--out <dir>]
```

## Contributing

Issues and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md). To report a security problem, see [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
