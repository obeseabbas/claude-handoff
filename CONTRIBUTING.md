# Contributing

Thanks for helping. handoff is deliberately small, so a few ground rules keep it that way:

- **No dependencies.** Node's standard library only, Node 18+.
- **Deterministic.** No summarisation, no model calls, no network access. Clean mode selects text; it never rewrites it.
- **Never commit real data.** Tests and examples use synthetic transcripts only. Don't attach real session transcripts, exports or settings to issues or pull requests. Reduce them to a synthetic case that shows the problem.

## Layout

| Path | What it is |
|---|---|
| `src/handoff.js` | Hook entry point, full export, redaction |
| `src/clean.js` | Clean mode |
| `src/install.js` | Installer / uninstaller |
| `tests/` | Tests (see the README) |

## Before opening a pull request

```sh
npm test
```

If your change affects what ends up in an export, add a case to `tests/clean-test.js` (or `tests/redact-test.js` for redaction). If you have the `claude` CLI and bash, `tests/run-test.sh` also checks the real hook end to end against a local mock API.

## Transcript format changes

Claude Code's transcript format is internal and changes between versions. If an export is missing something after a Claude Code update, an issue with the Claude Code version and a **synthetic** transcript snippet showing the new record shape is the most useful thing you can send.
