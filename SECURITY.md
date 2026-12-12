# Security

## Supported versions

Only the latest release gets security fixes. Version 1.0.2 fixes issues in 1.0.0 and 1.0.1 found by an AI-assisted security review, which is not a third-party penetration test or a certification (see [SECURITY_AUDIT.md](SECURITY_AUDIT.md)). Please upgrade by running the installer again.

## Reporting a vulnerability

Please don't open a public issue with exploit details. Use **Security → Report a vulnerability** on this repository; GitHub keeps the report private. If that button isn't available, open an issue that only asks for a private contact and contains no details. We aim to reply within a week, and we'll credit you in the release notes unless you'd rather not be named.

We'd especially like to hear about:
- a secret format that redaction misses, or ordinary text it destroys
- transcript or file content that makes the hook read or write outside the places listed below
- a way for the installer to damage or remove settings or files that aren't its own
- a `/handoff` command reaching the model when the hook is running

## What is installed

All paths are under your Claude config folder: `~/.claude`, or `CLAUDE_CONFIG_DIR`, which must be an absolute path.

| Path | What |
|---|---|
| `settings.json` | Two hook entries are added (the file is rewritten as 2-space JSON): `UserPromptSubmit`, and `UserPromptExpansion` with matcher `handoff`. Both run `node <config>/hooks/handoff/handoff.js` in exec form, so no shell is involved. The expansion entry also sets `onFailure: "block"`. Nothing else in the file changes. |
| `settings.json.bak-handoff-<time>` | A byte-exact copy of `settings.json` from before each change. Not removed on uninstall. |
| `hooks/handoff/handoff.js`, `clean.js`, `media.js` | The exporter. Node standard library only. |
| `hooks/handoff/.handoff-manifest.json` | SHA-256 hashes of the installed files. A handoff file whose hash no longer matches (you edited it) is never overwritten or deleted. |
| `skills/handoff/SKILL.md` | Makes `/handoff` appear in the `/` menu |

How the installer behaves:
- It runs with your normal user rights. It needs no administrator rights, adds no dependencies, makes no network requests and starts no other programs.
- If `settings.json` is a link (from a dotfiles manager), the file it points to is updated and the link is kept; the backup is written next to that file. On macOS and Linux the file's permissions are kept.
- It refuses, and changes nothing, when:
  - `settings.json` is not valid UTF-8 JSON, or doesn't have the shape Claude Code uses
  - `skills/handoff` or `hooks/handoff` already contains files that handoff didn't create
  - it gets an unknown command-line argument
- It writes files atomically. If writing the settings fails, a fresh install is rolled back.
- **Uninstall** (`--uninstall`):
  1. Removes the two hook entries first.
  2. Then removes only the files listed above.
  3. Removes a folder only if it is then empty.

  Anything else, including a handoff file you edited, is kept and listed.

## What the hook does

Claude Code sends every prompt you type to `UserPromptSubmit` hooks before contacting the model. That is the only way to stop `/handoff` from becoming a model request, so the hook runs on every prompt:

- **Any prompt that doesn't start with `/handoff`:**
  - The hook reads the prompt from standard input and exits within about a tenth of a second, with no output.
  - It writes, logs and sends nothing.
- **`/handoff …`:**
  - The hook exports the transcript locally and returns `decision: "block"`, so no model request is made.
  - A typo such as `/handoff please` gets a usage message and is blocked too.
  - It starts another program only in three cases: `reg.exe` on Windows (see [What an export reads](#what-an-export-reads)), the clipboard program when you add `copy` (see [Clipboard (`copy`)](#clipboard-copy); with `html` or `pdf` that is Windows PowerShell on Windows and `osascript` on macOS), and a browser when you add `pdf` (see [Images](#images-html-and-pdf)).
- **If the hook fails to start or times out** on the `/handoff` command, Claude Code blocks the command (`onFailure: "block"`).
- **If hooks are not running at all,** `/handoff` reaches the model as an ordinary request carrying the skill's short text, which says nothing was exported. Hooks don't run when:
  - `disableAllHooks` is set
  - organisation policy allows only managed hooks
  - Claude Code runs with `--bare` or `--safe-mode`
  - the folder is untrusted

  That is how Claude Code works, not something handoff can change.

## What an export reads

- **The transcript.** The current session's transcript (`<config>/projects/…/<session>.jsonl`) and its subagent transcripts. Claude Code gives the hook the transcript path.
- **Full modes** (`/handoff`, `/handoff all`):
  - These read the current contents of report files the session **successfully** created or edited: `.md`, `.txt`, `.json`, `.yaml`, `.xml`, `.csv`, `.html` and `.log`.
  - Only regular files inside the project folder are read.
- **Clean modes:**
  - The same report and documentation files, plus the project's root `README`, `CLAUDE.md`, `STATUS`, `CHANGELOG`, `TODO` and similar files.
  - Those root files are included only when the project folder is a git repository, and never from your home folder.
- **Never read**, only listed by name:
  - files outside the project folder
  - symbolic links, and files reached through linked folders
  - network paths (`\\server\share`, `//server`) and devices (`\\.\pipe\…`)
  - Claude's own config and memory folders
  - files with credential-like names: `.env*` and `*.env` (`.env.example` is not treated as one, but is never read as a report either), `*.local.*`, `secrets.*`, `*.tfstate`, `.npmrc`, `.netrc`, `.pgpass`, `credentials`, `id_rsa`, `*.pem`, `*.key` and similar
  - files with several hard links, and NTFS alternate data streams
  - files over 5 MB, unreadable files and binary files
- **Tool results in the transcript** are exported verbatim in full modes. There is one exception: when Claude read a credentials-style file with the Read, Edit or Grep tool, named one in a shell command (`cat ~/.npmrc`, `python -c "open('.env')"`, `source .env`), or printed environment variables (`env`, `printenv NAME`), the result is replaced with a note. This is a list of common cases, not every possible way: anything else is only pattern-redacted.
- **Desktop location.** On Windows the Desktop folder is read from the registry, using `%SystemRoot%\System32\reg.exe` by absolute path. It runs on every export unless `HANDOFF_OUT_DIR` is set. Apart from the clipboard program (only with `copy`), it is the only other program the hook starts. On Linux, `~/.config/user-dirs.dirs` is read instead.

## What an export writes

Each export writes one new `.txt` file (`.html` or `.pdf` with `html` or `pdf`), in `Desktop/Claude Handoffs` or in `HANDOFF_OUT_DIR`:
- It never overwrites a file. If the name is taken, `_2`, `_3`, … is added.
- On macOS and Linux the file is created with mode `0600` and the folder with `0700`.

## Clipboard (`copy`)

Only when you add `copy` (`/handoff copy`, `/handoff clean all copy`, …), after the file is saved:
- **What is copied:** the saved file's full text, which is already redacted. Nothing else.
- **How:** one system program, run by absolute path with the home folder as its working folder, receives the text on its standard input. The text is never passed as an argument, never goes through a shell and is never run. Windows uses `%SystemRoot%\System32\clip.exe`; macOS `/usr/bin/pbcopy`; Linux `wl-copy` (Wayland) or `xclip` / `xsel` (X11), only from `/usr/bin`, `/bin`, `/usr/local/bin` or `/run/current-system/sw/bin`, and only if the program's real file is owned by root and not writable by group or others. `PATH` and the project folder are never searched (see EXP-01 in [SECURITY_AUDIT.md](SECURITY_AUDIT.md)).
- **With `html` or `pdf` (1.4.0): the file itself.** The clipboard receives a reference to the saved file (what a file manager's Copy puts there), never its contents or its path as text:
  - **Windows:** `%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe -NoLogo -NoProfile -NonInteractive -STA -Command <fixed script>`. The script is a constant in `src/handoff.js` and uses .NET only (no cmdlets, so no module is loaded from `PSModulePath`, which is also set to the system module folder). The file's path is passed only in the environment variable `HANDOFF_CLIP_FILE`, never in the command line, so no part of a file or folder name is ever parsed as code. No `-ExecutionPolicy`, `-EncodedCommand` or other override is used: if a system policy restricts PowerShell (Constrained Language Mode, AppLocker, WDAC), copying fails and the message says so. The rest of the environment, including any PowerShell lockdown setting, is passed unchanged.
  - **macOS:** `/usr/bin/osascript -l JavaScript -e <fixed script> <path>`. The path is a separate argument (always absolute, so it can never be read as an option) and is only ever used as data.
  - **Linux:** `xclip -selection clipboard -t text/uri-list -in` or `wl-copy --type text/uri-list`, with the same trust rules as above, receiving the file's `file://` URL (percent-encoded, so a name cannot add lines) on standard input. Programs that read a `text/uri-list` as text see the path. `xsel` cannot copy files and is not used for them.
  - Before any program runs, the export must still be a regular local file (not a link, a folder or a network path); if it was deleted, nothing is started. The clipboard keeps only the reference: a file moved, deleted or changed before you paste is what the paste gets (or nothing), so keep the export folder private. Pasted as text (on Linux, and possibly macOS), the reference is the file's path, including your user name.
  - Out of scope, as for every program handoff starts: someone who already controls your environment variables (for example a CLR profiler or `SystemRoot` on Windows, `LD_PRELOAD` on Linux) can redirect any program you run. A repository cannot: programs are started by absolute path from the home folder, never looked up in `PATH` or the project.
- **Never read:** handoff never reads the clipboard, so what you had copied before is replaced, not seen.
- **Failure:** if no program is found, it fails or it takes longer than 20 seconds, the file is still saved and the message says `Warning: NOT copied to the clipboard` and why.
- **Privacy risks you take on by copying:** the clipboard is shared by every program running as you, and many can read it; on X11, any program with access to the display can. Over SSH with X11 forwarding, the export goes to the clipboard of the computer you connected from. Clipboard history (Windows **Win+V**, clipboard managers) can keep the export after you paste it. Clipboard sync (Windows cloud clipboard, Apple Universal Clipboard, some Linux clipboard managers) can copy it to your other devices or to a cloud service. Turn these off, or don't use `copy`, if that matters for a given export.

## Images (`html` and `pdf`)

Only when you add `html` or `pdf`. The text is the same redacted export as the `.txt`; images are added to it.

**Where images come from**
- Image blocks stored in the transcript: images you pasted or attached, and tool results (Read, browser and computer-use screenshots). Their bytes are already in the transcript; nothing else is read for them.
- Files Claude sent you with SendUserFile. The transcript stores only their path. handoff uses, in order: the bytes of a Read of the same path in this session, if the file was not changed after it; otherwise the file as it is on disk now, labelled "current file on disk at export time, not stored in the transcript" (a matching size is reported but is not treated as proof that the file is unchanged). A file that no longer exists is reported as such.
- Those files are read only from the project folder and from **this session's scratchpad folder**, through the same gate as other files (no links, junctions, hard links, network paths, credential-like names, alternate data streams; regular files only; 20 MB at most). The scratchpad folder is located from the session id Claude Code passes to the hook (plus the ids recorded in this transcript when the session was continued), using Claude Code's layout `<temp>/claude/s/<12 digits>/scratchpad` or `<temp>/claude/<project>/<session id>/scratchpad`. A path written in the transcript never decides which folder is allowed. The folder itself must be a real folder inside `<temp>/claude`, not a link; on macOS and Linux both must belong to you and not be writable by others. This layout is not documented by Anthropic; if it changes, such files are reported as unavailable rather than looked for elsewhere. No other part of your temporary or home folder is read. A presented path outside the project folder is resolved (to compare it with these folders) only if it is inside the temporary folder; no folder named elsewhere is touched.
- Never fetched: images by URL, remote files, PDF attachments (a note says they are not embedded), SVG (can contain scripts).

**Validation.** Each image is parsed in full, not only by its header: PNG chunk by chunk with checksums, JPEG segment by segment through the scan data, GIF block by block, WebP chunk by chunk. Unknown critical data, truncation, checksum errors, animation frames outside the image, dimensions over 16,384 pixels a side or 40 megapixels, and images over 20 MB are rejected. Text, EXIF/GPS, XMP and comment metadata, JPEG thumbnails, JPEG extension and reserved segments, extra data in GIF looping extensions, GIF plain-text blocks and anything after the image's end are removed before embedding (JPEG orientation and the GIF loop count are kept; JPEG keeps only the segments needed to decode it). ICC colour profiles are kept as they are, including their description text. Pixel data itself can hide information; that cannot be removed. Only PNG, JPEG, GIF and WebP are embedded.

**Limits.** At most 2,000 distinct images, 400 megapixels and 150 MB of decoded image data per export (base64 adds a third in HTML), and 256 MB per HTML file; at most 120 MB of HTML is sent to the browser for PDF. Embedding stops at a deadline that leaves time inside the hook's 60-second limit; anything past a limit is listed as not included, with the reason. If the text itself could not be written in time, the file ends with a note saying so and the message warns. A PDF export stopped by the time limit leaves its private temporary folder behind; the next PDF export removes such folders once they are 15 minutes old. The transcript is read line by line, so memory use stays near the size of the session's content rather than the size of the file. A synthetic 402 MB session with 836 images exports in about 2.5 s (HTML) and 30 s (PDF) with a peak of about 0.5 GB of memory on a desktop PC.

**The HTML file**
- No scripts, no external resources, no fonts, iframes, forms, objects or SVG. All transcript text is HTML-escaped; tags are produced only by handoff. Images are `data:` URIs.
- A Content Security Policy: `default-src 'none'; img-src data:; style-src 'sha256-…'; base-uri 'none'; form-action 'none'`, so even if some text escaped, a browser would run no script and load nothing.
- The image warning is at the top of every file.

**PDF printing**
- Browsers: Google Chrome or Chromium. **Microsoft Edge is used only if you set `HANDOFF_PDF_ALLOW_EDGE=1`**: on Windows its built-in Microsoft account sign-in was seen opening HTTPS connections to Microsoft while printing, through the operating system's networking, which the flags below cannot block (review FR-1). No way for the export's content to reach those connections is known, but handoff cannot rule it out, so Edge is opt-in. Brave is not used (headless printing did not finish in testing).
- They are looked for only in fixed install locations: on Windows `Google\Chrome` and `Chromium` (and, with the opt-in, `Microsoft\Edge`) under `Program Files` or `Program Files (x86)` on the system drive (an environment variable pointing anywhere else is ignored; the file must be a regular file, not a link or junction); on macOS the app bundles in `/Applications` (owned by root or you, not writable by others); on Linux `google-chrome`, `chromium` (and, with the opt-in, `microsoft-edge`) in `/usr/bin`, `/bin`, `/usr/local/bin`, `/opt/…` or `/run/current-system/sw/bin`, where the program and every folder above it must be owned by root and not writable by others. Snap and Flatpak browsers are not used. `PATH` and the project folder are never searched (see EXP-01 in [SECURITY_AUDIT.md](SECURITY_AUDIT.md)).
- It runs with no shell, arguments as a list, a hidden window, and a new private temporary folder holding the profile, a copy of the HTML, the browser's own temporary files and the PDF. That folder is deleted afterwards, also on failure or timeout. Your own browser profile, cookies, history and extensions are not used. The browser receives only an allow-listed set of environment variables (system folders, `PATH`, home, display, locale and font settings), not tokens or other values from your environment.
- Flags: `--headless`, `--user-data-dir=<temporary>`, `--disable-extensions`, `--no-first-run`, `--disable-background-networking`, `--disable-component-update`, `--disable-sync`, `--disable-default-apps`, `--no-pings`, `--disable-domain-reliability`, `--disable-breakpad`, `--password-store=basic`, `--use-mock-keychain`, `--proxy-server=http://127.0.0.1:9`, `--proxy-bypass-list=<-loopback>`, `--host-resolver-rules=MAP * ~NOTFOUND`, `--no-pdf-header-footer`, `--print-to-pdf=<temporary>`. The browser's sandbox and web security are left on.
- Networking: every request made through the browser's own network stack must go through the proxy, and every host name and IP address, the proxy's own included, is mapped to "not found", so such requests fail before any connection is made. Browsers still *try* background requests despite the flags (Edge was seen trying Microsoft and Bing hosts); these fail the same way. The flags do **not** cover browser components that use the operating system's networking (which is why Edge is opt-in), local-network discovery (mDNS, UDP 5353), or settings forced by an enterprise policy.
- Tests: `tests/media-test.js` checks with a local listener that a page loading images from it (by address and by name) and the export cause no connection to it, and that the same page without the network flags does connect. It also watches, at operating-system level (`netstat` on Windows, `/proc` on Linux, `lsof` on macOS), every TCP connection the browser and its child processes open while printing, and fails on any connection to a non-loopback address. This passes with Google Chrome on Windows, macOS and Linux in CI; with Edge on a Windows PC signed in to a Microsoft account it fails, as described above.
- If printing fails, takes too long, or no browser is found, the HTML is saved instead and the message says why.
- The PDF's metadata contains the export's title (project name and time) and, as its creator, the browser's user-agent string (operating system family and browser version).
- Residual risks: an enterprise browser policy can override command-line flags (for example force a proxy, or extensions); the browser is a large program parsing a file handoff wrote, so a browser vulnerability could matter (the content is escaped, script-free and CSP-restricted, and the browser's sandbox stays on); the PDF itself contains no scripts or links to outside resources.

**What redaction cannot do for images.** Text redaction never looks inside images. A screenshot can show passwords, keys, tokens, personal data or other people's information. Every HTML and PDF export says so at the top and in the result message. Look at the images before sharing the file.

**Clipboard.** With `copy`, an `html` or `pdf` export is copied as a file reference (see [Clipboard (`copy`)](#clipboard-copy)). Anything that pastes it receives the whole file, images included, and images are not redacted.

## External communication

None from handoff itself. The hook makes no network requests or model requests and uses no dependencies. `tests/security-test.js` checks this on every CI run by blocking network, socket and child-process calls, and `tests/media-test.js` does the same for HTML exports. With `copy`, the clipboard program is a local program; handoff itself sends nothing anywhere, but clipboard sync on your system may (see above). With `pdf`, the browser's network stack is disabled as described above, with the limits described there (Edge only on request). Installing with `npx github:…` downloads the repository from GitHub once.

## Redaction and its limits

Before an export is written, known credential formats are replaced with `[REDACTED]`:
- provider API keys and tokens
- JWTs, `Authorization`, `Cookie` and `Set-Cookie` values
- private-key blocks, URL passwords and connection strings
- `KEY=value`, `"key": "value"` and JSON-escaped secrets
- password flags

Your home folder path is shown as `~` (also in JSON-escaped and Git Bash `/c/Users/…` form), and private reasoning (thinking) blocks are always left out.

Redaction works by pattern, so it **cannot** catch:
- secrets with no label and no known shape (a random string on its own line, a bare AWS secret key, a seed phrase)
- secrets split across lines, or with the value on the next line (1.0.1 caught some of these; 1.0.2 no longer scans across line breaks, because that let a crafted fragment erase later parts of an export)
- a quoted password that ends in a backslash, and tokens with an unusual prefix (`x-sk-…`)
- secrets disguised with look-alike or invisible characters
- personal information such as names, emails and addresses, which is not redacted at all

It occasionally redacts harmless text, such as a sentence beginning "Password: must…". **Read an export before you share it.**

## Risks you should know about

- **Cloud-synced Desktops.** If OneDrive, iCloud, Dropbox or Google Drive syncs your Desktop, exports are uploaded with it. handoff warns when the output folder looks synced. Set `HANDOFF_OUT_DIR` to keep exports local.
- **Exports outlive transcripts.** Claude Code's transcript cleanup doesn't delete exports. Delete old exports yourself.
- **Prompt injection.** An export contains content from outside your conversation: web pages, tool output and repository files. Some of it may try to manipulate an AI that reads the export.
  - Each real section marker ends with a random per-export tag, named in the export's header. A marker-shaped line without the tag did not come from handoff. The tag protects the export's structure, not what is written inside a section.
  - Even so, treat an export as untrusted input to the receiving AI, and don't give that AI tools it could misuse.
- **`/handoff` in every project.** The command is installed for your user account, so it takes precedence over a project's own `handoff` skill or command.
- **Mid-message mentions.** Only a message that *starts* with `/handoff` is handled by the hook. If you ask Claude to run `/handoff` partway through a message, Claude may invoke the skill itself. Nothing is exported, and Claude will say so.
- **Images are not redacted.** HTML and PDF exports embed screenshots and pictures as they are. See [Images](#images-html-and-pdf).
- **Redaction is pattern-based.** It misses secrets with no label or known shape, secrets split across lines or with the value on the next line, and disguised secrets; it does not touch personal information. See [Redaction and its limits](#redaction-and-its-limits). Read an export before you share it.
- **Disabled hooks.** If hooks are not running (`disableAllHooks`, managed-hooks-only policy, `--bare` or `--safe-mode`, an untrusted folder), nothing is exported and `/handoff` reaches the model as an ordinary message carrying the skill's short note. See [What the hook does](#what-the-hook-does).
- **Transcript format.** Claude Code's transcript format is internal and undocumented. A future Claude Code update may cause content to be missed until handoff is updated.

## Repository settings

- **On:** private vulnerability reporting, CodeQL code scanning (default setup), Dependabot alerts and security updates, Dependabot version updates for GitHub Actions, secret scanning with push protection, and immutable releases (from 1.0.2 on: a published release's tag and files can't be changed).
- **Rulesets:** `main` can't be deleted or force-pushed. Release tags (`v*`) can't be deleted or moved once created. Ordinary pushes and merges to `main` are not restricted, so maintenance isn't blocked.
- **Off:** the wiki and projects.
- **Not available for this repository:** secret scanning for non-provider patterns and secret validity checks. GitHub didn't enable them for this repository; they need GitHub Advanced Security.
- **Earlier releases:** 1.0.0 and 1.0.1 were published before immutable releases were turned on, so they are not immutable. Their tags are protected by the ruleset.

## Installing a version you have checked

- **Same-named npm package.** `npx claude-handoff` and `npm i -g claude-handoff` install an unrelated npm package with the same name. Always use the `github:` form.
- **Pin a commit SHA.** `npx github:obeseabbas/claude-handoff#<tag>` installs that tag. A full commit SHA is safer, because it cannot be moved.
- **Check the files.** Each release page lists the SHA-256 hashes of `src/*.js` and attaches them as `SHA256SUMS.txt`. To check the source before running anything, download it at the full commit SHA, read the files in `src/`, compare their hashes, then run `node src/install.js`. The README's [Inspecting before you install](README.md#inspecting-before-you-install) gives the exact steps.
- **Network.** Installing with `npx github:…` downloads the repository from GitHub. The installer, the hook and every export run locally; handoff makes no network requests and no model requests. With `pdf`, the browser that prints the file has its network stack blocked, with the limits described under Images (`html` and `pdf`).
- **Requirements:** Claude Code 2.1.299 or later, and Node.js 18 or later.
