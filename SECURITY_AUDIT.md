# Security audit: handoff 1.0.1 → 1.0.2

**Type:** an AI-assisted security review. Claude Code agents ran the review; the maintainer directed it and approved the release. **This is not an independent third-party penetration test or a certification**, and it does not show that handoff is free of vulnerabilities. It records what was examined, what was found, what was fixed and what remains.

**Scope:** release v1.0.1 (commit `6208b44`):
- `src/handoff.js`, `src/clean.js`, `src/install.js`
- the skill text the installer writes
- the documentation, the CI workflow, the GitHub repository and the release configuration

**Date:** December 2026.

## Methodology

1. **Five separate AI-agent reviews**, run in parallel. Each agent ran read-only on its own and couldn't see the others' results:

   | Reviewer | Focus |
   |---|---|
   | 1 | Installer and system integration (`INS-`) |
   | 2 | Exporter and untrusted input (`EXP-`) |
   | 3 | Privacy and credential exposure (`PRV-`) |
   | 4 | Supply chain and the GitHub repository (`SUP-`) |
   | 5 | Claude Code integration and adversarial review (`CCI-`), checked against Claude Code's hook and skill documentation |

2. **Reproduction.** Every finding rated Medium or above was reproduced before it was accepted, mostly in temporary folders with synthetic transcripts and dummy credentials. The rest were confirmed from the code or from Claude Code's documentation, and the register says so. Nobody tested against a real Claude configuration, real credentials or private project data.
3. **Triage.** Duplicate findings from different reviewers were merged; the register shows every original ID. Severity reflects realistic preconditions, not the worst case.
4. **Fixes.** Only the lead implemented fixes. The rules were: no new dependencies, no broad rewrites, the four commands and the zero-model-request design kept, and the install kept to one command.
5. **Regression tests.** Most fixed findings have a deterministic check (the register names it; a few are covered only by review or documentation) in `tests/security-test.js` or the existing suites. The checks run in temporary folders and use only synthetic data.
6. **Re-review.** The fixes were re-reviewed by fresh agents that had not written them, and the fixes for their findings were reviewed again twice: a second re-review and a final focused review of the last changes (see [Re-review](#re-review)). The new tests were also run against the code before each round of fixes, to check that they fail there.

## Threat model

### Assets
- The conversation, code and file contents held in transcripts.
- Credentials that appear in transcripts or project files.
- The user's Claude Code configuration: `settings.json`, hooks, skills and memory.
- The integrity of the hook. It runs on every prompt, with the user's rights.

### Trust boundaries and inputs

| Input | Trusted? | Notes |
|---|---|---|
| The `prompt` that Claude Code passes to the hook | Partly | Typed by the user, but it can also come from scheduled tasks or other sessions. It is only matched against `/handoff`, never run or logged. |
| Transcript content | **Untrusted** | It holds tool output, web pages, file contents and subagent messages, any of which can be written by an attacker. It is only parsed as JSON and printed as text. Paths found in it are never trusted. |
| Project files (reports, README) | **Untrusted** | A cloned repository may be malicious. Only regular files inside the project are read, and no symbolic links are followed. |
| `settings.json` | Trusted, but its format is validated | It belongs to the user. Unexpected shapes are refused. |
| Environment (`CLAUDE_CONFIG_DIR`, `HANDOFF_OUT_DIR`, `PATH`) | Trusted | It is the user's own environment. The hook looks up no program through `PATH`; the installer reads `PATH` only to find a stable `node` path, without running anything. |
| The upstream repository and releases | Trusted when pinned | See *Compromised upstream* below. |

### Privileges
- The installer and the hook need only the user's normal rights. Neither asks for administrator rights. Neither changes Claude Code's permissions, sandbox or trust settings, or adds any auto-approval.

### Filesystem boundaries
- **The installer writes only:**
  - `settings.json` and its backup
  - `hooks/handoff/` and `skills/handoff/`

  All three are in the Claude config folder.
- **An export writes:** one new file in its output folder.
- **An export reads:**
  - the session transcript and its subagent transcripts
  - regular files inside the project that the session wrote successfully
  - in clean mode inside a git project, the root documentation files

### Threats considered
- **A malicious repository or transcript.** It could try to make the exporter:
  - read files outside the project, through paths, links, network shares or devices
  - forge export structure
  - exhaust CPU or memory
  - get a planted program run
- **A compromised upstream distribution.** Moved tags, a hijacked branch, a lookalike npm package, CI actions changed upstream.
- **Accidental credential disclosure.** Secrets in tool output or files, and exports synced to the cloud or shared with another AI.
- **Local attackers and concurrency.** Other users reading exports, races on the output file name, concurrent edits to `settings.json`.
- **Prompt injection carried by exports.** Content written to manipulate the AI that later reads the export.
- **Integration failure.** `/handoff` reaching the model when the hook fails.

### Classification
- **handoff vulnerability:** a flaw in handoff's code or docs that we can fix.
- **Claude Code limitation:** behaviour of Claude Code that handoff can't change, such as hooks being disabled or the transcript format being internal.
- **User awareness:** a risk that is inherent in exporting conversations, which the docs now explain, such as the limits of redaction, cloud sync and prompt injection.

## Findings register

**Severity:** Critical, High, Medium, Low or Info.

**Status:**
- **Fixed:** the code is changed and a regression test covers it.
- **Mitigated:** the risk is reduced, and the remainder is documented.
- **Accepted:** the risk is documented and not changed.
- **Open:** it needs a repository setting that the maintainer must apply.

Line numbers point to the v1.0.2 code that holds the fix.

### High

| ID (aliases) | Area | Finding | Preconditions / impact | Fix (v1.0.2) | Regression test | Status |
|---|---|---|---|---|---|---|
| **EXP-01** (INS-02, SUP-04) | `handoff.js` `desktopDir` (l. 840) | On Windows, the Desktop lookup ran `reg` by bare name. Windows searches the current folder for programs first. | A `reg.exe` in the project folder runs with the user's rights when `/handoff` is used. Claude Code 2.1.3xx sets an environment variable that turns that search off, which blocks the attack inside Claude Code. Running the documented CLI exporter directly in an untrusted checkout was exploitable. Affects 1.0.0 and 1.0.1. | Absolute `%SystemRoot%\System32\reg.exe` with the working folder set to the home folder. On Linux, `user-dirs.dirs` is parsed instead of running `xdg-user-dir`. | `EXP-01` static check; `EXP-01` planted-`reg.exe` test (Windows) | Fixed |
| **PRV-01** | `handoff.js` `SECRET_PATTERNS` (l. 699), README | Redaction missed many common credential formats, and the README overstated what it covered. | Secrets in tool output were exported unredacted. | About 40 more patterns: provider tokens, webhooks, `Authorization`/`Cookie`, cloud keys, password flags, config-file formats and PEM/PGP variants. Docs corrected, with the limits listed. | `PRV-01/02` corpus: 136 synthetic formats, checked token by token, so a partial leak fails | Fixed (residual limits documented) |

### Medium

| ID (aliases) | Area | Finding | Fix | Test | Status |
|---|---|---|---|---|---|
| **INS-01** (CCI-02) | `install.js` `checkOwnership` (l. 242), uninstall | The installer overwrote an existing user `handoff` skill, and uninstall recursively deleted `skills/handoff` and `hooks/handoff`, including the user's own files. | Files are recognised as handoff's by a signature and a manifest of hashes. Foreign files make install refuse. Uninstall removes only handoff's own files and empty folders. | `INS-01` (×3) | Fixed |
| **EXP-02** (PRV-03, CCI-07) | `handoff.js` `noteTouchedFiles`/`collectReports`/`readProjectFile` (l. 587–681) | Full exports appended the current contents of any `.md/.txt/.json/...` path named in an Edit/Write call, including failed or denied calls, files outside the project and Claude's memory folder. | Only successful writes count. Reading goes through a single gate: inside the project only, not in config or memory folders, no credential-like names, lstat/realpath checks. | `EXP-02` (×2), `PRV-03` | Fixed |
| **EXP-03** | `handoff.js`, `clean.js` (path handling) | A transcript path such as `\\host\share\x.md` was passed to `existsSync`/`statSync`. On Windows that sends an SMB request, which can leak the user's NTLM hash, and `\\.\pipe\…` reaches local named pipes. | Network and device paths are recognised (`isNetworkPath`, l. 560) and only listed, never touched. The clean-mode delete parser skips them too. | `EXP-03`, which traps every fs call | Fixed |
| **EXP-05** (INS-03, CCI-04b) | `readProjectFile`, `clean.js` docs | Symbolic links and linked folders were followed, so a cloned repo could link `NOTES.md` to a private file and have it embedded. | lstat rejects links; realpath must stay inside the project; the credential-name check runs on the real path. | `EXP-05` (links on POSIX, junction on Windows) | Fixed |
| **PRV-05** (CCI-04a) | `clean.js` (l. 296) | Clean mode auto-embedded root files matching README/notes/todo/… from any working folder, including the home folder, Documents and `*.local.*` files. | Auto-include only in a git project root, never the home folder. `notes` removed from the list. `*.local.*` is never read. | `PRV-05`, `CCI-04` | Fixed |
| **PRV-04** | `handoff.js` `sensitiveTarget` (l. 570), `renderUser` | Tool results from reading credential files (a Read of `.env`, `cat ~/.npmrc`, `printenv`) were exported verbatim, and redaction can't catch unlabelled values. | Results of the Read, Edit, Write and Grep tools on credentials-style files, of shell commands that name one, and of environment dumps are replaced with a note; Write/Edit content and diffs for such files are not shown. A deny-list: other ways remain pattern-redacted only (RR1-9). | `PRV-04`, `RR1-9/RD-3` | Mitigated |
| **PRV-02** | `redact` | Secrets inside JSON-escaped strings (`\"password\":\"…\"`, `\n` in PEM) were missed. | The patterns accept escaped quotes and newlines. | `PRV-01/02` corpus | Fixed |
| **PRV-06** (CCI-05, INS-10, EXP-10) | output folder | "Exports stay on your machine" is false when the Desktop is synced by OneDrive or iCloud. Exports were created with default permissions. | A warning when the output path looks cloud-synced, documented in the README and SECURITY. POSIX mode 0600 for files and 0700 for folders, including an existing default folder. Exclusive create. | `PRV-09` (POSIX) | Mitigated (user awareness) |
| **EXP-07** (CCI-03) | section markers | Content in files or tool output could forge `---- USER PROMPT ----` markers, and the prompt-injection risk of exports wasn't disclosed. | A random per-export tag on every structural marker, explained in the export header. A prompt-injection section in the README and SECURITY. | `EXP-07` | Mitigated (user awareness) |
| **PRV-07** | `isGenuinePrompt` (l. 360) | Output of a `!` shell command could be treated as a typed prompt, moving the task boundary and mislabelling content. | Bash input and output entries are excluded. | `PRV-07` | Fixed |
| **CCI-01** | `install.js` hook entries (l. 79–83), skill text (l. 424) | If the hook couldn't start or timed out, `/handoff` reached the model with the whole conversation. The skill text then gave a wrong cause and fix. | Exec-form hooks, plus `onFailure: "block"` on the `UserPromptExpansion` entry, so `/handoff` is blocked if the hook fails. Neutral skill text. Verified end to end on Claude Code 2.1.340. | `CCI-01` (×2), end-to-end | Fixed. When hooks are *disabled* (by policy, `--bare` or `--safe-mode`), the skill text still reaches the model: a Claude Code limitation, documented. |
| **SUP-01** | GitHub repository | `main` and the release tags are mutable: there are no rulesets, and releases are not immutable. Installs by tag or branch trust whoever controls the repository. | Docs recommend pinning to a commit SHA, and each release lists SHA-256 hashes. Rulesets now protect `main` (no deletion or force-push) and `v*` tags (no deletion or move). Immutable releases are on from 1.0.2. Hashes are published from 1.0.2 on, as `SHA256SUMS.txt` on the release. | n/a | Fixed (repository settings) |

### Low and Info

| ID (aliases) | Finding | Fix | Test | Status |
|---|---|---|---|---|
| **EXP-04** (CCI-09, PRV-13) | Some regexes were quadratic. About 160 K crafted characters pushed the export past the 60 s hook timeout, and `/handoff` then reached the model (see CCI-01). | Bounded quantifiers and linear (indexOf) parsers. The first fix still left new slow patterns (RR1-2), and the second still left two (RR2-6). After the third round, the reviewers' scan of every pattern on 300 KB adversarial lines takes at most about 0.5 s per pattern, and the tests hold each shape to 1.5 s. This is measured, not proven: a shape no one tried may still be slow, and the hook's 60 s timeout then blocks the export (it fails closed). | `EXP-04`, `RR1-2` (×3) | Fixed |
| **EXP-06** (CCI-08) | A private-key header in one tool result could erase everything up to a later footer. A quoted `<command-name>/handoff` hid messages, and prompts such as `/handoff:x` were dropped. | The PEM match is bounded; filters are anchored to the hook's own grammar. | `EXP-06` | Fixed |
| **EXP-08** | One malformed record, a BOM, `null` metadata or an unreadable file aborted the export. | Robust parsing; unreadable files become notes. A transcript too large for memory still fails, but closed. | `EXP-08` (×2) | Fixed |
| **EXP-09** | Concurrent exports in the same second could collide and fail. | Exclusive create with `_2`, `_3`… | `EXP-09` (12 in parallel) | Fixed |
| **EXP-12** (PRV-14, CCI-21) | Export names could carry bidi or invisible characters and exceed byte limits. Unknown content-block types were dumped. Clean mode's size message was misleading. | `safeName` strips format characters and is byte-bounded; unknown blocks are summarised, not dumped; message reworded. | `EXP-12`, `PRV-14` | Fixed |
| **INS-04** (CCI-10, SUP-09) | The hook command was a shell string, so paths containing shell characters could break it or be interpreted. Windows shell detection could disagree with Claude Code's. | Exec form (`command` plus `args`), with no shell. | `INS-04/CCI-10` | Fixed |
| **INS-05** | A failure in the middle of an install left a half-installed state. | Order: scripts, then settings, then skill and manifest. A fresh install rolls back if writing the settings fails. Uninstall changes the settings before deleting the files. | `INS-05` | Fixed |
| **INS-06** (CCI-14) | A symlinked `settings.json` was replaced by a plain file, and its POSIX mode was lost. | The real path is written and its mode kept. | `INS-06` (POSIX) | Fixed |
| **INS-07** | Non-UTF-8 settings were re-encoded, and backups weren't byte-exact. | Strict UTF-8 decode; refusal otherwise; byte-exact backup copies. | `INS-07` | Fixed |
| **INS-08** | Unknown arguments (such as `--uninstal`) performed an install. | Only `--uninstall` and `--help` are accepted; anything else exits with code 2. | `INS-08` | Fixed |
| **INS-09** (EXP-11) | The exporter ignored `CLAUDE_CONFIG_DIR` when excluding Claude's own files. | Both locations are excluded. | `PRV-03` | Fixed |
| **INS-11**, **INS-12** | Unexpected `settings.json` shapes, and a relative `CLAUDE_CONFIG_DIR`, were accepted. | Both are refused before any change. | `INS-11`, `INS-12` | Fixed |
| **INS-13** | Concurrent changes to `settings.json` could be lost, and backups accumulate. | The file is re-read just before the atomic rename, and the install aborts if it changed. Backups are kept on purpose and documented. | `INS-05` | Mitigated |
| **CCI-06** | A `/handoff` mentioned partway through a message can be invoked by Claude itself, which no hook sees. | The skill text no longer overrides the rest of the message and doesn't guess a cause. Documented. | `CCI-01` | Mitigated (Claude Code behaviour) |
| **CCI-11** | On macOS and Linux the pinned node path pointed into a versioned folder, which breaks after a Node upgrade. | The installer prefers the `node` on `PATH` that resolves to the same binary. | not covered (reviewed only) | Fixed, not verified on real macOS or Linux |
| **CCI-12** | No minimum Claude Code version was stated. | Documented as 2.1.299 or newer, based on Claude Code's changelog. | n/a | Mitigated |
| **CCI-13** (INS-14) | `tests/run-test.sh` ran against the developer's real Claude config. | Uses a throwaway `CLAUDE_CONFIG_DIR` by default. | the script itself | Fixed |
| **CCI-15** (SUP-03) | An unrelated npm package is named `claude-handoff`, so `npx claude-handoff` runs someone else's code. | A README and SECURITY warning; the `github:` form is always used. | n/a | Mitigated (user awareness) |
| **CCI-16**, **CCI-17** | The usage message hid the typed text; the docs said hooks load only at session start. | Fixed. | `CCI-16` | Fixed |
| **CCI-18** | Claude Code may write the transcript slightly after the last turn. | Not observed, because the hook runs at the next prompt. | n/a | Accepted |
| **CCI-19** | The transcript format is internal to Claude Code. | Documented. | n/a | Accepted (Claude Code limitation) |
| **CCI-20** | A global hook that reads every prompt is a sensitive position. | It reads the prompt only from standard input and never logs it. Install hashes are kept in the manifest. | `No network…` | Accepted |
| **PRV-08** | Task-mode exports included the compaction summary of earlier work. | Replaced with a one-line marker. | e2e/clean | Fixed |
| **PRV-09**, **PRV-10** | Exports had default permissions and showed the home folder path in full. | 0600; home shown as `~`. | `PRV-09`, `PRV-10` | Fixed |
| **PRV-11**, **PRV-12** | False positives in redaction; tests accepted partial leaks. | Descriptive keys are kept; tests check every token. | `PRV-11`, `PRV-01/02` | Fixed (3 accepted false positives remain) |
| **PRV-15** | The child process wasn't documented. | Documented. | n/a | Fixed |
| **SUP-02** | Private vulnerability reporting was off, although SECURITY.md pointed to it. | Enabled. | n/a | Fixed (repository setting) |
| **SUP-05** | CI actions weren't pinned. | Pinned to full commit SHAs with `persist-credentials: false`, a timeout and Dependabot. | CI | Fixed |
| **SUP-06** | The CI badge was red from a cancelled job. | Superseded: CI on the 1.0.2 commits is green on all six jobs. | CI | Fixed |
| **SUP-07** | No published checksums. | From 1.0.2 on: SHA-256 of `src/*.js` on the release page, plus the install manifest. | n/a | Fixed at release |
| **SUP-08** | Dependabot and code scanning were off; the wiki and projects were on. | `dependabot.yml` added. Dependabot alerts and security updates and CodeQL default setup enabled; the wiki and projects disabled. | n/a | Fixed (repository settings) |
| **SUP-10** | Commits are not signed. | n/a | n/a | Accepted |

**Not vulnerabilities** (checked and found sound):
- Transcript content is never executed or evaluated.
- There is no prototype pollution.
- Export file names are confined to the output folder.
- The hook uses only documented Claude Code mechanisms. It always exits 0: with no output for ordinary prompts, and with a JSON block decision for `/handoff`.
- Nothing weakens Claude Code's permissions or security warnings.
- The repository and its history contain no secrets or personal data.
- CI has read-only permissions and no secrets.

## Known limitations and accepted risks

- **Redaction is pattern matching.** It misses unlabelled secrets, secrets split across lines, secrets on the line after their label, and secrets with look-alike characters. The synthetic corpus lists 17 such misses (`tests/fixtures/secrets.js`, `KNOWN_MISSES`). Personal information is not redacted at all.
- **Full exports include tool output verbatim:** command output, fetched web pages and file contents. Read an export before sharing it.
- **Prompt injection.** The per-export tag makes forged markers detectable, but it can't stop an AI from following instructions in quoted content.
- **When hooks are not running**, `/handoff` reaches the model with the skill text. This is a Claude Code limitation.
- **Cloud sync** of the Desktop is detected only by folder name.
- **macOS and Linux** were tested in CI only, not with a real Claude Code session. Symbolic-link and file-mode checks run only there.

## Tested platforms

| Platform | How |
|---|---|
| Windows 11, Node 24, Claude Code 2.1.340 | End to end: all suites, plus real Claude Code sessions against a local mock API in an isolated config folder. Zero model requests for all four commands. Fail-closed behaviour checked with deliberately broken hooks. |
| Windows, macOS, Linux; Node 20 and 22 | GitHub Actions: all automated suites, including the symbolic-link, permission and file-mode checks on POSIX |

## Re-review

Two fresh agents that had not written the fixes reviewed them:
- one attacked the code changes
- one checked the docs, tests and release hygiene

Both returned CONDITIONAL GO. All their findings are listed below with how each was resolved. The rows above already include the corrected wording.

| ID | Severity | Finding | Resolution | Test | Status |
|---|---|---|---|---|---|
| **RR1-1** | Medium | The new password pattern skipped quoted values containing a backslash, so some passwords that 1.0.1 redacted were exported (a regression). | Escaped pairs allowed inside quoted values (still linear). | `RR1-1` | Fixed |
| **RR1-2** (RD-1) | Medium | Several of the new redaction patterns were quadratic or cubic. A crafted 40 KB line made `/handoff` exceed the hook timeout. Two parsers were also quadratic on unclosed tags. | Every scan bounded. Line prefixes rewritten. indexOf parsers. | `RR1-2` (×3) | Fixed |
| **RR1-3** | Medium | Values from the transcript (file paths, agent descriptions, agent ids, timestamps) could contain line breaks, so a forged marker line could end with the real tag. Redaction could also strip the tag from a marker. Agent-message tags in the user's own shell output were parsed as reports. | One sanitiser for every value on a marker line. Markers protected from redaction. Agent messages parsed only from harness-delivered entries. | `RR1-3` | Fixed |
| **RR1-4** | Low | Clean mode cut an agent report short where the report itself mentioned the agent-message tag. | A report ends at its own closing tag. A quoted closing tag still cut it short; see RR2-13. | `RR1-4` | Fixed in RR2-13 |
| **RR1-5** | Low | Gaps in the file gate: a config folder reached through a link, credentials-file paths (such as `.docker/config.json`) not checked on report files, hard links, NTFS data streams, and the check-then-read race. | Real config paths compared. The credentials-file rule applied to the given and the real path. Hard links and data streams refused. The read goes through one handle, checked with fstat. The race was not fully closed by this; see RR2-10. | `RR1-5`, `RD-10b` | Fixed in RR2-10 |
| **RR1-6** | Low | Clean mode silently dropped report names containing "key" or "wallet" and the user's `!` shell commands. | Narrower name rule. Left-out report files listed with the reason. `!` commands shown again, without being taken as the start of a task. | `RR1-6` | Fixed |
| **RR1-7** | Low | New false positives: prose after a lone private-key header, `NAME = "x"`, `$PWD`, method calls. | Patterns narrowed. | `RR1-7` | Fixed |
| **RR1-8** | Low | macOS and Linux automount paths (`/net/host`) were treated as local, and delete targets outside the project were looked up on disk. A directory link inside a project that points to a network share is still followed by the operating system. | Automount prefixes treated as network paths. Out-of-project delete targets are not looked up. | `RR1-8` | Fixed (the link-to-share case needs a crafted repository plus link privileges on Windows; accepted) |
| **RR1-9** (RD-3) | Info / Medium (docs) | Hiding credential-file results is a deny-list, and the docs overstated it. | Coverage widened: Grep, any shell command naming such a file, `printenv NAME`, more file names. The docs now call it best effort. | `RR1-9/RD-3` | Mitigated |
| **RR1-10** | Low | Installer: hook matching by substring could remove a user's own hook. A stale temp file blocked reinstall. An edited handoff file was overwritten. Uninstall removed pre-existing empty folders and groups. | Exact matching. Stale temps cleaned. Manifest hashes protect edited files. Only handoff's own folders and emptied groups are removed. | `RR1-10` | Fixed |
| **RD-2, RD-4 to RD-9, RD-11, RD-13** | Low / Info | Documentation statements that were inaccurate or overstated. Among them: the output format "unchanged", home paths, uninstall listing, the manifest's purpose, the `reg.exe` frequency, release hashes, symlinked-settings backups. | Corrected in README, SECURITY.md, CHANGELOG and this file. The example export was updated to the 1.0.2 format. | n/a | Fixed |
| **RD-10** | Low | Some tests could not fail: four corpus entries, the planted-`reg.exe` check, and no tests for INS-09, INS-13, PRV-08 or `/handoff:x`. | Tests added or tightened. Each new test was run against the code before the fix and fails there. | `RD-10*` | Fixed |
| **RD-12** | Info | CI is sound. Node 20 has reached end of life. | No change. | n/a | Accepted |

After these fixes, the changed code went through a second, focused re-review; see below.

### Second re-review

A third fresh agent, which had written none of the fixes, attacked the code after the first re-review's fixes. It ran 19 evidence scripts, using synthetic data in temporary folders and no network. Its verdict was **CONDITIONAL GO**: do not release until RR2-1 to RR2-6 are fixed and three overstated claims are corrected. All findings were fixed or are listed as accepted below. Every new `RR2-*` test was run against the code before this round and fails there (10 of 10). The reviewer's evidence scripts were rerun against the fixed code. All pass, except for the four accepted misses in RR2-7.

| ID | Severity | Finding | Resolution | Test | Status |
|---|---|---|---|---|---|
| **RR2-1** | Medium | A content block ending in `-----BEGIN PGP PRIVATE KEY BLOCK-----` made redaction swallow the following blank lines. The attacker's last line was then glued onto the next real marker, which kept its tag. This defeated the RR1-3 protection. | Redaction now runs on each piece of content between marker lines separately, never across a marker. The PGP pattern's empty alternative was removed. | `RR2-1/2` | Fixed |
| **RR2-2** | Medium | An unclosed `key="…password…" value="` in content redacted everything up to the next quote anywhere later in the export. That included marker lines and later tool calls, so a malicious command could vanish from the export. | Per-section redaction (as RR2-1). The attribute patterns no longer cross line breaks and are bounded. | `RR2-1/2` | Fixed |
| **RR2-3** | Medium | Clean mode parsed tags inside a subagent's result as structure. A nested `<task-notification>` could turn a failed agent into "completed" with a fake result. A report that merely mentioned the tag lost its fields, which was a regression from the first re-review. A quoted `<agent-message>` created a fake tagged report line. Reachability depends on Claude Code relaying the tags unescaped; it sometimes escapes them. | Envelope-only parsing. A notification or agent message must start the entry. Fields are read only from the header before `<result>`, and the result (to the last `</result>`) is opaque text. | `RR2-3/13`, `RR2-3` | Fixed |
| **RR2-4** | Medium | Regression from 1.0.1: private keys inside quoted strings, JSON arrays, `echo` commands or comment-prefixed lines had only their header redacted, and the body was exported. | After any private-key header, every base64 run of 16+ characters on the following lines is redacted, up to the END line or two lines without one (linear). | `RR2-4/5/7` | Fixed |
| **RR2-5** | Low–Medium | Regression from the first re-review: the `$PWD` fix stopped `$password = '…'` (PHP, Perl, PowerShell) from being redacted. | Only `$PWD` and `$OLDPWD` are excluded. | `RR2-4/5/7` | Fixed |
| **RR2-6** | Low | The jdbc and XML-attribute patterns were still quadratic (about 3.8 s on 300 KB). A crafted 1 MB README pushed `/handoff clean` past the hook timeout. It failed closed. The RR1-2 claim "well under 1.5 s" was therefore false. | Both bounded; both shapes added to the timing tests. The same README now exports in 0.25 s. The EXP-04 wording was corrected. | `RR2-6` | Fixed |
| **RR2-7** | Low | More regressions from 1.0.1: URL passwords containing `#` or `?`, hosts followed by `\|`, `}` or `*`, JWTs with a segment longer than 4096 characters, key names longer than 40 characters, Vault `secret_id`, a value on the next line, a quoted value ending in a backslash, `x-sk-…`. | Fixed: URL passwords and hosts, uncapped JWTs (still linear), longer key names, `secret_id`/`role_id`. **Accepted and documented** in SECURITY.md: a value on the next line (1.0.1 caught it by scanning across line breaks, which is how RR2-2 erased content), a quoted value ending in a backslash, and `x-sk-`. | `RR2-4/5/7` | Fixed / Accepted |
| **RR2-8** | Low | The credential-command check was too broad: any PowerShell `$env:` command, `echo $PWD`, `grep process.env` and similar had their output hidden in full exports. | `$env:`/`$NAME` only with credential-like names. Only path-like words are checked against credential file names, and code words such as `process.env` are excluded. The note now reads "it may show environment variables". | `RR2-8/9/12` | Fixed (`jq .env`-style commands are still hidden; fails safe) |
| **RR2-9** | Low | The narrowed name rule let `prod-keys.json`, `aws-keys.csv` and similar be read as reports. | Plural `keys` as a word is sensitive; `rootkey` added. Singular names such as `key-decisions.md` stay readable. | `RR2-8/9/12` | Fixed |
| **RR2-10** | Low | The RR1-5 check-then-read race was still open: a parent folder swapped for a link between the checks and the open could make the export read a file outside the project. | After opening, the path is resolved again; it must still be inside the project and be the same file (device and inode) as the open handle. | `RR2-10` (static); the reviewer's race script now reads neither file | Fixed |
| **RR2-11** | Low | A failed upgrade left new scripts with old manifest hashes, so every other version refused to install, and uninstall left `handoff.js` behind. | Before replacing scripts, the manifest records both the old and the new hashes. | `RR2-11/14` | Fixed |
| **RR2-12** | Low | False positives: `MAX_TOKENS = 4096`, `PRIMARY_KEY = id`, `CACHE_KEY = make_cache_key(…)`, `PRIVATE_KEY_PATH=…`, `docker run -u 1000:1000`, `<max_tokens>4096</max_tokens>`. | Descriptive names and function calls skipped in `NAME=value` lines. `-u user:pass` only with curl, wget or httpie. Descriptive XML tags skipped. | `RR2-8/9/12` | Fixed (a few remain, such as `mnemonic: LDA`; accepted, they fail safe) |
| **RR2-13** | Low | An agent report that quoted the closing `</agent-message>` tag was cut there. | The message runs to the last closing tag (envelope parsing, as RR2-3). | `RR2-3/13` | Fixed |
| **RR2-14** | Info | (a) Header values could add a second "Markers:" line. (b) `--password` at the end of a block reached into the next line. (c) Some invisible characters were not escaped. (d) Uninstall with nothing installed removed an empty `"hooks": {}`. (e) A user file named `settings.json.handoff-tmp-…` could be deleted. (f) A race in stale-temp cleanup could crash. (g) A deeply nested Agent field crashed clean mode. (h) The clean header and README said all terminal output is left out, though the user's own `!` output is kept. (i) A slow command-check regex on 100 K newlines. | All fixed: header values sanitised; flag pattern limited to one line; more characters escaped; only emptied structures removed; exact temp names; null-safe; string-only fields; wording corrected; regex limited to one line. | `RR2-14a`, `RR2-14g`, `RR2-11/14` | Fixed |

After these fixes, `npm test` passed on Windows 11, and the isolated end-to-end run with real Claude Code made zero model requests for all four commands.

### Final focused review

One more fresh agent, which had written none of the fixes, reviewed only the changes made after the second re-review, looking for new regressions. Its verdict was **CONDITIONAL GO**: fix FR-1 before release, and fix or document FR-2 and FR-3. It confirmed that content can no longer forge, glue onto or erase a marker in any mode, and that the file-gate and installer changes hold.

| ID | Severity | Finding | Resolution | Test | Status |
|---|---|---|---|---|---|
| **FR-1** | Low (fails closed) | The new private-key body scan searched for the next escaped `\n` from scratch on every line. A crafted 4.9 MB report file made `/handoff clean` take 104 s, past the 60 s hook timeout, so the export was blocked. The same fix also showed that, when a body exceeded the scan's line cap, lines after the cap were exported. | Line-break positions are cached across the whole scan, so it is linear. The line cap was removed. The same file now exports in under 1 s. | `FR-1` | Fixed |
| **FR-2** | Low | Regressions from the RR2-12 false-positive fixes: `--user admin:pw` without curl on the same line, XML and `NAME=` keys that hold a password word but also a descriptive word (`<cache_password>`, `REDIS_CACHE_PASSWORD`), and password values shaped like a function call (`Summer(2024)`). | Password-named keys are never treated as descriptive. The `-u`/`--user` rule applies everywhere again, except to numeric ids and `user:user` (`-u 1000:1000`, `-u root:root`). | `FR-2/3` | Fixed |
| **FR-3** | Low | The narrower credential-variable check showed `echo $DBPASSWORD`, `$GHTOKEN`, `$env:GITHUB_PAT` and similar again. | SECRET, TOKEN and PASSWORD match anywhere in a variable name; KEY, PASS, AUTH and PAT only as a separate part (so `$MONKEY_COUNT` stays visible). | `FR-2/3` | Fixed |
| **FR-4** | Info | The clean-mode parsers read one notification or agent message per entry, starting at the beginning of the entry's text. Two in one entry, or text before the envelope, would lose a status. | Checked against the maintainer's local Claude Code transcripts: every notification entry starts with the envelope and holds exactly one; the multi-notification and preamble shapes occur only in API request logs, which handoff doesn't read. No change. | n/a | Accepted |
| **FR-5** | Info | The original full-block PEM rule takes about 2 s per MB of empty key headers. This is unchanged from 1.0.1 and linear. | No change. | n/a | Accepted |

All five review rounds found something, so more issues may remain. That is why this document is not a statement that handoff is secure.

## 1.1.0: clipboard (`copy`) review

1.1.0 adds an optional `copy` argument that writes the saved export to the system clipboard. Claude Code's documentation has no hook field that shows a Copy button or touches the clipboard, so this is done by the hook itself. A fresh AI agent that had not written the code reviewed it for security regressions. **Verdict: GO.** It found no way for transcript content, project files, `PATH` or the export text to change which program runs, add arguments or reach a shell; the clipboard is never read; and without `copy` no program starts.

| ID | Severity | Finding | Resolution | Test | Status |
|---|---|---|---|---|---|
| **CB-1** | Low | On timeout, the clipboard program got SIGTERM; one that ignored it could outlast the 20 s limit (still bounded by the 60 s hook timeout). | `killSignal: "SIGKILL"`. | `clipboard-test` (options) | Fixed |
| **CB-2** | Low (docs) | The docs said only LF becomes CRLF on Windows; exports can contain CR and CRLF too. | Checked: `clip.exe` stores every line break (LF, CR, CRLF) as one CRLF. Docs reworded; the real round-trip test now includes CR and CRLF. | `clipboard-test` (real round trip) | Fixed |
| **CB-3** | Info | The "characters" count counted UTF-16 units. | Counts characters (code points). | n/a | Fixed |
| **CB-4** | Info (docs) | Over SSH with X11 forwarding the export goes to the client's clipboard; on X11 any program with display access can read it. | Both stated in README and SECURITY.md. | n/a | Fixed |
| **CB-5** | Info (tests) | Linux CI had no graphical session, so the Linux program choice was never exercised. | CI runs the clipboard tests on Linux under a virtual X display with `xclip`, including a real round trip; Windows and macOS CI also run a real round trip. | CI | Fixed |
| **CB-6** | Info | A root-relative `SystemRoot` (`\Windows`) was accepted. | Only a drive path (`C:\…`) is accepted; network and `\\?\` paths refused. | `clipboard-test` (program choice) | Fixed |

## 1.2.0: images (`html`, `pdf`) review

1.2.0 adds HTML and PDF exports with embedded images (`src/media.js`). A fresh AI agent that had not written the code reviewed it adversarially, treating transcript content and every file Claude wrote as attacker-controlled. It looked at image recovery, HTML injection, image validation, browser executable selection, PDF generation, privacy and memory/time limits, and reproduced findings in a temporary folder with synthetic data. **It found no Critical or High issues.** Areas it found sound: file access (paths, links, junctions, hard links, swaps, network and device paths, 8.3 names, scratchpad folders derived only from session ids), HTML escaping and the Content Security Policy, marker spoofing, the validators' bounds, the enforcement of the byte and count limits, browser selection (no `PATH` or project lookup, so the EXP-01 class is not reintroduced), argument handling, profile isolation and cleanup, and the streaming transcript reader.

| ID | Severity | Finding | Resolution | Test | Status |
|---|---|---|---|---|---|
| **IMG-1** | Medium | Trimming line breaks with `/^\n+\|\n+$/` took quadratic time: a 250 KB run of line breaks in any tool output made `/handoff all html` take 63 s (past the 60 s hook limit). A `pdf` export stopped by the limit left its temporary HTML copy in the temporary folder. | Linear trim. The text pass also checks a hard deadline and, if reached, ends the file with a visible note (and the message says so). PDF exports remove their own temporary folders left over from an export that was stopped (over 15 minutes old, owned by the user, exact name pattern). | `media-test` (review: line breaks; no browser) | Fixed |
| **IMG-2** | Low | GIF frames were not checked against the logical screen, so a "1x1" GIF could carry a 65535x65535 frame, bypassing the dimension limits. | Every GIF frame, APNG frame (`fcTL`) and WebP frame (`ANMF`) must lie inside the image. | `media-test` (review: frames) | Fixed |
| **IMG-3** | Low | JFIF/JFXX thumbnails (which can show an uncropped original) and GIF plain-text extensions survived metadata removal. | JFIF kept without a thumbnail; JFXX and GIF plain text removed. ICC colour profiles are kept and documented. | `media-test` (review: thumbnails) | Fixed |
| **IMG-4** | Low | Small, highly compressed images at the size limit could make PDF printing slow enough to time out (the fallback worked). | A 400-megapixel total across embedded images. | `media-test` (review: pixel budget) | Fixed |
| **IMG-5** | Info | On macOS and Linux the temporary folder may be shared: the scratchpad folders were not checked for ownership, and a FIFO swapped in by another user could block the hook. | The `<temp>/claude` and scratchpad folders must belong to the user and not be writable by others; files are opened with `O_NOFOLLOW` and `O_NONBLOCK` (this also applies to report files). | `media-test` (review: scratchpad permissions; CI on macOS and Linux) | Fixed |
| **IMG-6** | Info | On Windows, `Program Files` on any drive was accepted, and a comment claimed a permission check that is only done on POSIX. | Only the system drive's `Program Files` folders; comment corrected. (Controlling the hook's environment already allows `NODE_OPTIONS`, so this added no real vector.) | `media-test` (review: system drive) | Fixed |
| **IMG-7** | Info | A presented image Claude had viewed was embedded from the transcript without the credential-like file name check applied to files read from disk. | The name check applies to every image with a file path. | `media-test` (review: names) | Fixed |

### Final focused review (1.2.0)

Before release, a second fresh agent reviewed the PDF browser launch, the scratchpad access boundaries, image validation and network isolation, with experiments on a Windows PC. **It found no Critical or High issues.** It confirmed file containment (no read outside the project folder or the session's scratchpad), argument and file-URL handling, timeout and cleanup, `removeStaleTemp`, and that inside the browser's network stack the resolver rule blocks host names and IP literals alike, including DNS-over-HTTPS and QUIC.

| ID | Severity | Finding | Resolution | Test | Status |
|---|---|---|---|---|---|
| **FR-1** | Medium | Microsoft Edge, then the first browser chosen on Windows, opened HTTPS connections to Microsoft (OneAuth/WAM sign-in for the Windows Microsoft account) while printing. They go through the operating system's networking, outside the proxy and resolver flags. The documented "no connection is made" was false on that path, and the network test, which only watched a local listener, could not see it. Reproduced independently with an OS-level watch (`40.99.217.50:443`); two candidate Edge switches did not stop it. No path from the export's content into those connections was found, but none can be ruled out. | Google Chrome or Chromium are used; Edge only with `HANDOFF_PDF_ALLOW_EDGE=1`, and the message names the reason when Edge is skipped. Network docs now state exactly what the flags cover. | `media-test` (final review FR-1; OS-level connection watch of the browser's process tree on all three platforms) | Fixed |
| **FR-2** | Low | The 8.3/`/private/var` fallback resolved any folder a presented path named, outside the allowed folders, before the containment checks (no read outside was possible, but it could touch a network mount or hang on one). | The fallback runs only for paths inside the temporary folder (as configured or resolved). | `media-test` (final review FR-2) | Fixed |
| **FR-3** | Low | JPEG extension/reserved segments (`0xF0`–`0xFD`, `0xC8`), bytes after the Adobe APP14 header and extra sub-blocks of GIF looping extensions were kept, so hidden data survived "metadata removal". No active content. | JPEG keeps only the segments needed to decode it (APP14 only at its fixed size); GIF looping extensions are rebuilt with only the loop count. ICC profiles are still kept, documented. | `media-test` (final review FR-3) | Fixed |
| **FR-4** | Info | The browser inherited the whole environment (tokens included). | Allow-listed environment; `--password-store=basic` and `--use-mock-keychain`. | `media-test` (final review FR-4) | Fixed |
| **FR-5** | Info | On Linux only the browser file's own ownership was checked, not the folders above it. | Every folder above it must be root-owned and not writable by others (sticky folders aside). | CI on Linux (Chrome is found and prints) | Fixed |
| **FR-6** | Info | Brave on Windows did not finish printing a one-line page in 40 s (cleanup after the kill worked). Reproduced (over 60 s). | Brave is not used. | `media-test` (final review FR-1/FR-6) | Fixed |
| **FR-7** | Info | Browsers bind UDP 5353 (mDNS) outside the proxy and resolver rules; Edge's IPv6 probe does a UDP `connect()` to an IP literal (sends nothing). Neither carries export content. | Documented as a limit of the flags. | — | Accepted |

Accepted and documented: ICC profiles are kept (their description text included); the PDF's metadata contains the title and the browser's user-agent string; an `html` export stopped by the hook time limit can leave a partial `.html` in the output folder (the linear text pass and deadlines make this unlikely); the browser is a large program that parses the HTML (escaped, script-free, CSP-restricted, sandbox on); an enterprise browser policy can override the command-line flags.

## 1.3.0: task ranges (`/handoff N`) review

1.3.0 adds an optional number of tasks. A fresh AI agent that had not written the code reviewed it (not a third-party audit) against the requirements: argument parsing, the backward scan over typed prompts, queued prompts, compaction, earlier `/handoff` commands, subagents across the range boundary, clean-mode coverage, and unchanged behaviour without a number (it compared the 8 text/html combinations with `main` on a richer synthetic session). **Verdict GO; no Critical or High findings.**

| ID | Severity | Finding | Resolution | Test | Status |
|---|---|---|---|---|---|
| **TR-1** | Medium (conditional) | `isGenuinePrompt` trusts `origin.kind: "human"` before rejecting `<command-name>` text, so a built-in command such as `/model` or `/compact` recorded with that origin would count as a task. Checked locally against real transcripts (read on the user's machine only): built-in commands are recorded without an origin and were already not counted; typed skill commands carry `human` and rightly count. | Built-in session commands (`/model`, `/compact`, `/clear`, `/config` …) are never tasks, whatever their origin; skill and custom commands still are. | `tasks-test` (built-in commands) | Fixed |
| **TR-2** | Low | The comparison with 1.2.0 would be skipped in CI (shallow checkout, no tags), and the changelog said "16 commands, byte for byte" for a 12-command comparison with tags, times and sizes masked. | CI checks out with `fetch-depth: 0`; the test fails instead of skipping in CI; wording corrected. | `tasks-test` (comparison with v1.2.0) | Fixed |
| **TR-3** | Low | CLI: `--tasks` with no value, or `--tasks=3`, was ignored and the default export ran. | Both are errors. | `tasks-test` (CLI) | Fixed |
| **TR-4** | Info | The 200-character limit counted surrounding spaces (a small change from 1.2.0); oversized input and Unicode digits got no explanation. | Trimmed before the check; both explained. | `tasks-test` (parser) | Fixed |
| **TR-5** | Info | Docs: "a message you send while Claude is working" is only part of the task when Claude reads it mid-turn; the file name carries the count exported, not the count asked for. | Wording corrected. | — | Fixed |

## 1.4.0: file copy (`copy` with `html` / `pdf`) review

1.4.0 lets `copy` put the saved HTML or PDF file itself on the clipboard. On Windows it starts one more system program, Windows PowerShell. Given EXP-01, a fresh AI agent that had not written the code (not a third-party audit) reviewed the new program launches: executable trust, command injection, environment variables, operating-system policies, file handling and data exposure. It ran a parse check (no cmdlets, so nothing autoloads), dry runs of the exact PowerShell launch with hostile file names (names come back as data), a simulated Constrained Language Mode (fails safely, with an honest message) and URL-encoding checks (a name cannot add lines). **Verdict GO; no Critical, High, Medium or Low findings.**

| ID | Severity | Finding | Resolution | Test | Status |
|---|---|---|---|---|---|
| **FC-1** | Info | Someone who already controls the user's environment variables (CLR profiler variables or `SystemRoot` on Windows, `LD_PRELOAD` on Linux) can redirect PowerShell, as they can every other program the user runs. A repository cannot: the program is started by absolute path, never looked up in `PATH`, `PATHEXT` or the project, with the home folder as working folder. | No change. Environment variables are not stripped, so OS policy settings such as `__PSLockdownPolicy` keep working. Out-of-scope note added to SECURITY.md. | `filecopy-test` (fixed program, planted programs, lockdown setting kept) | Documented |
| **FC-2** | Info | Pasted as text, the file reference is a path (Linux `text/uri-list`; possibly macOS), which includes the user name. Windows puts no text format on the clipboard. | Documented in README and SECURITY.md. | `filepaste-test` (the page receives no text) | Documented |
| **FC-3** | Info | The clipboard references the file: someone who can write to the export folder could swap it before the paste. The default folder is private, and the export is a regular file, not a link. | Documented: keep the export folder private. | `filecopy-test` (links, folders, deleted files refused) | Documented |
| **FC-4** | Info | A code comment said `PSModulePath` holds only the system module folder; Windows PowerShell also adds its admin-only Program Files folder. No impact: the script loads no modules. | Comment corrected. | — | Fixed |
| **FC-5** | Info | Existing code: `trustedPosixProgram` checks the program file but not its parent folders. Exploiting this needs same-user write access to a system program folder, which is already a compromise. | Not changed in this release. | — | Accepted |
| **FC-6** | Info | A leftover code block in `runClipboardProgram`; an enterprise Desktop on a network share gives an honest "network path" failure. | Cleaned up; behaviour documented. | `filecopy-test` | Fixed |
