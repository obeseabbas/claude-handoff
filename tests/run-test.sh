#!/usr/bin/env bash
# End-to-end test for /handoff (Git Bash on Windows, or any POSIX shell).
# 1. Builds a real Claude Code session against the local mock API (mock-api.js):
#    two turns with a file write, read, edit, a subagent report, a report.md, a thinking
#    block and a fake secret.
# 2. Runs `/handoff`, `/handoff all`, `/handoff clean` and `/handoff clean all` (and, below,
#    the eight html/pdf commands) through the
#    real installed hook and counts the model requests the mock receives (must be 0).
# 3. Checks the exported files, then runs the redaction and five-subagent fixture tests.
# Exports go to <workdir>/handoffs (HANDOFF_OUT_DIR), not the Desktop. Claude Code uses a
# throwaway CLAUDE_CONFIG_DIR with this working tree installed (HANDOFF_USE_REAL_CONFIG=1 to
# test the copy installed in your real config instead).
# Usage: tests/run-test.sh [workdir]
set -u
HERE="$(cd "$(dirname "$0")" && (pwd -W 2>/dev/null || pwd))"
W="${1:-$(mktemp -d)}"
mkdir -p "$W"; W="$(cd "$W" && (pwd -W 2>/dev/null || pwd))"   # native path: Node gets it unconverted below
P="$W/testproj"; OUT="$W/handoffs"; LOG="$W/mock.log"; PORT=8765
rm -rf "${P:?}" "$LOG" "${OUT:?}"; mkdir -p "$P" "$OUT"
export HANDOFF_OUT_DIR="$OUT"
# Isolation: unless HANDOFF_USE_REAL_CONFIG=1, Claude Code runs against a throwaway config
# folder with this working tree's hook installed, never your real ~/.claude (its hooks,
# plugins, settings env or credentials).
if [ "${HANDOFF_USE_REAL_CONFIG:-0}" != 1 ]; then
  export CLAUDE_CONFIG_DIR="$W/claude-config"
  rm -rf "${CLAUDE_CONFIG_DIR:?}"; mkdir -p "$CLAUDE_CONFIG_DIR"
  node "$HERE/../src/install.js" > "$W/install.out" || { echo "FAIL  install into $CLAUDE_CONFIG_DIR"; exit 1; }
  echo "Using isolated CLAUDE_CONFIG_DIR=$CLAUDE_CONFIG_DIR"
fi
export MSYS_NO_PATHCONV=1 MOCK_CWD="$P"   # stop Git Bash rewriting "/handoff" into a Windows path
node "$HERE/mock-api.js" $PORT "$LOG" > "$W/mock.out" 2>&1 & MOCK=$!
trap 'kill $MOCK 2>/dev/null' EXIT
sleep 1
export ANTHROPIC_BASE_URL=http://127.0.0.1:$PORT ANTHROPIC_API_KEY=sk-dummy-test CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1
cd "$P"
fail=0; ok() { echo "PASS  $1"; }; bad() { echo "FAIL  $1"; fail=1; }

claude -p --model claude-sonnet-5-5 --permission-mode acceptEdits --output-format json "STEP1: create notes.txt" < /dev/null > r1.json
SID=$(node -e 'console.log(require(process.argv[1]).session_id)' "$P/r1.json")
claude -p --model claude-sonnet-5-5 --permission-mode acceptEdits --resume "$SID" "STEP2: edit notes.txt and get a subagent report" < /dev/null > r2.txt
grep -q "BETA (edited)" notes.txt && ok "turn 2 edited notes.txt" || bad "notes.txt not edited"
[ -f report.md ] && ok "subagent wrote report.md" || bad "report.md missing"

before=$(grep -c "/v1/messages" "$LOG")
ls "$OUT" 2>/dev/null | sort > "$W/before.txt"
claude -p --model claude-sonnet-5-5 --resume "$SID" "/handoff" < /dev/null > h1.txt 2>&1; echo "--- /handoff printed:"; cat h1.txt
claude -p --model claude-sonnet-5-5 --resume "$SID" "/handoff all" < /dev/null > h2.txt 2>&1; echo "--- /handoff all printed:"; cat h2.txt
after=$(grep -c "/v1/messages" "$LOG")
[ "$before" = "$after" ] && ok "no model request during /handoff (mock saw $before before, $after after)" || bad "model requests during /handoff: $((after-before))"

NEW=$(ls "$OUT" | sort | comm -13 "$W/before.txt" -)
T=$(echo "$NEW" | grep -v _all | head -1); A=$(echo "$NEW" | grep _all | head -1)
[ -n "$T" ] && [ -n "$A" ] && ok "two new files: $T, $A" || bad "export files not created"
T="$OUT/$T"; A="$OUT/$A"
grep -q "STEP2" "$T" && ! grep -q "STEP1: create" "$T" && ok "/handoff starts at the latest prompt" || bad "task boundary wrong"
grep -q "STEP1: create" "$A" && grep -q "STEP2" "$A" && ok "/handoff all has both turns" || bad "all-mode incomplete"
grep -q "TOOL CALL: Edit" "$T" && grep -q "FILE CHANGE (diff)" "$T" && ok "edit and diff exported" || bad "edit/diff missing"
grep -q "SUBAGENT TRANSCRIPT" "$T" && grep -q "Subagent report: notes.txt has three lines" "$T" && ok "subagent transcript and report exported" || bad "subagent missing"
grep -q "REPORT FILES WRITTEN" "$T" && grep -q "line two was edited" "$T" && ok "report.md contents appended" || bad "report contents missing"
grep -q "All done. Final answer" "$T" && ok "final response exported" || bad "final response missing"
grep -q "PRIVATE-REASONING-MARKER" "$T" "$A" && bad "thinking leaked" || ok "thinking excluded"
grep -q "Z9y8X7w6V5u4" "$T" "$A" && bad "secret leaked" || ok "secret redacted"
grep -q "abc123def456" "$T" "$A" && bad "API_KEY value leaked" || ok "API_KEY value redacted"
grep -qE "^/handoff|<command-name>/handoff" "$A" && bad "earlier /handoff appears in the all-export" || ok "earlier /handoff not exported"
# Third run: the earlier /handoff commands must not become the task boundary.
claude -p --model claude-sonnet-5-5 --resume "$SID" "/handoff" < /dev/null > h3.txt 2>&1
NEW3=$(ls -t "$OUT" | head -1)
grep -q "STEP2" "$OUT/$NEW3" && grep -q "All done. Final answer" "$OUT/$NEW3" && ok "repeat /handoff still exports the STEP2 task" || bad "repeat /handoff used a /handoff as boundary"
[ "$(grep -c /v1/messages "$LOG")" = "$after" ] && ok "still no model requests" || bad "model request on repeat"

# Task ranges (v1.3.0): the session has two typed prompts and two earlier /handoff commands.
claude -p --model claude-sonnet-5-5 --resume "$SID" "/handoff 2" < /dev/null > h7.txt 2>&1; echo "--- /handoff 2 printed:"; cat h7.txt
claude -p --model claude-sonnet-5-5 --resume "$SID" "/handoff clean 5 html" < /dev/null > h8.txt 2>&1; echo "--- /handoff clean 5 html printed:"; cat h8.txt
claude -p --model claude-sonnet-5-5 --resume "$SID" "/handoff all 3" < /dev/null > h9.txt 2>&1; echo "--- /handoff all 3 printed:"; cat h9.txt
[ "$(grep -c /v1/messages "$LOG")" = "$after" ] && ok "no model request during the task-range commands" || bad "model request during task ranges"
T2=$(ls "$OUT" | grep '_2tasks\.txt$' | head -1)
[ -n "$T2" ] && grep -q "STEP1: create" "$OUT/$T2" && grep -q "STEP2" "$OUT/$T2" && grep -q "^Tasks: *2 of 2 requested" "$OUT/$T2" && ok "/handoff 2 has both tasks ($T2)" || bad "/handoff 2 wrong"
grep -q "Tasks: 2 of 5 requested (only 2 in this session)" h8.txt && ls "$OUT" | grep -q '_2tasks_clean\.html$' && ok "/handoff clean 5 html: all 2 tasks, count reported" || bad "/handoff clean 5 html wrong"
grep -q "either all" h9.txt && ok "/handoff all 3 refused with an explanation" || bad "/handoff all 3 not refused"

# Clean modes.
claude -p --model claude-sonnet-5-5 --resume "$SID" "/handoff clean" < /dev/null > h4.txt 2>&1; echo "--- /handoff clean printed:"; cat h4.txt
claude -p --model claude-sonnet-5-5 --resume "$SID" "/handoff clean all" < /dev/null > h5.txt 2>&1; echo "--- /handoff clean all printed:"; cat h5.txt
[ "$(grep -c /v1/messages "$LOG")" = "$after" ] && ok "no model request during /handoff clean and clean all" || bad "model request during clean modes"
C=$(ls "$OUT" | grep '_clean\.txt$' | grep -v _all_clean | head -1); CA=$(ls "$OUT" | grep '_all_clean\.txt$' | head -1)
[ -n "$C" ] && [ -n "$CA" ] && ok "clean files: $C, $CA" || bad "clean files missing"
C="$OUT/$C"; CA="$OUT/$CA"
grep -q "Reduction: " h4.txt && grep -q "Original export: " h4.txt && grep -q "Clean export: " h4.txt && ok "clean message shows both sizes and the reduction" || bad "clean message incomplete"
grep -q "STEP2" "$C" && ! grep -q "STEP1: create" "$C" && grep -q "STEP1: create" "$CA" && ok "clean task boundary / clean all range" || bad "clean range wrong"
grep -q "Subagent report: notes.txt has three lines" "$C" && grep -q "All done. Final answer" "$C" && ok "clean keeps subagent report and final answer" || bad "clean lost report/answer"
grep -qE "created +report\.md" "$C" && grep -qE "modified +notes\.txt" "$C" && ok "clean file inventory" || bad "clean inventory wrong"
grep -q "TOOL CALL\|TOOL RESULT\|FILE CHANGE\|PRIVATE-REASONING-MARKER\|Z9y8X7w6V5u4\|abc123def456" "$C" "$CA" && bad "clean contains excluded or secret content" || ok "clean excludes raw tool I/O, diffs, thinking and secrets"
[ "$(wc -c < "$C")" -lt "$(wc -c < "$T")" ] && ok "clean is smaller than full" || bad "clean not smaller"

# copy (v1.1.0): only with HANDOFF_TEST_REAL_CLIPBOARD=1, because it overwrites the clipboard.
if [ "${HANDOFF_TEST_REAL_CLIPBOARD:-0}" = 1 ]; then
  before_copy=$(grep -c /v1/messages "$LOG")
  claude -p --model claude-sonnet-5-5 --resume "$SID" "/handoff clean copy" < /dev/null > h6.txt 2>&1; echo "--- /handoff clean copy printed:"; cat h6.txt
  [ "$(grep -c /v1/messages "$LOG")" = "$before_copy" ] && ok "no model request during /handoff clean copy" || bad "model request during /handoff clean copy"
  grep -q "Copied to the clipboard" h6.txt && ok "clean copy reports the copy" || bad "clean copy did not report a copy"
fi

# html and pdf (v1.2.0): all eight multimedia commands, with no model request.
before_media=$(grep -c /v1/messages "$LOG")
i=7
for c in "html" "all html" "clean html" "clean all html" "pdf" "all pdf" "clean pdf" "clean all pdf"; do
  claude -p --model claude-sonnet-5-5 --resume "$SID" "/handoff $c" < /dev/null > h$i.txt 2>&1; echo "--- /handoff $c printed:"; cat h$i.txt
  grep -qE "\.(html|pdf)" h$i.txt && grep -q "images are not redacted" h$i.txt && ok "/handoff $c wrote a multimedia export" || bad "/handoff $c did not write a multimedia export"
  i=$((i+1))
done
[ "$(grep -c /v1/messages "$LOG")" = "$before_media" ] && ok "no model request during the eight html/pdf commands" || bad "model request during html/pdf commands"

echo; node "$HERE/redact-test.js" || fail=1
echo; node "$HERE/clean-test.js" | grep -v "^PASS" || true
node "$HERE/clean-test.js" > /dev/null || fail=1
echo; [ $fail = 0 ] && echo "ALL TESTS PASSED" || echo "SOME TESTS FAILED"
exit $fail
