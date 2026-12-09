# Security

## What handoff touches

- **Reads:**
  - the current session's transcript (`~/.claude/projects/…/<session>.jsonl`) and its subagent transcripts
  - report, status and documentation files in your project
- **Writes:**
  - one `.txt` file per export, in `Desktop/Claude Handoffs` or `$HANDOFF_OUT_DIR`
- **The installer changes:**
  - `~/.claude/settings.json` (two hook entries; a backup is written first)
  - `~/.claude/hooks/handoff/`
  - `~/.claude/skills/handoff/`
- **Never:** makes network requests, runs model requests, or uses dependencies.

The hook runs on every prompt you submit. For anything other than `/handoff`, it reads the hook input and exits with no output.

## Handling exports safely

Exports contain your conversation, code excerpts, file paths and report contents. Redaction is pattern-based, best-effort and cannot catch every secret. **Read an export before you share it**, and don't commit exports to public repositories.

## Reporting a vulnerability

Please don't open a public issue with exploit details. Use GitHub's **Security → Report a vulnerability** on this repository. If that isn't available, open an issue that only asks for a private contact. We aim to reply within a week.

Examples of what we'd like to hear about:
- a secret format that redaction misses
- a way for transcript content to make the hook write outside its output folder
- a way for the installer to damage existing settings
