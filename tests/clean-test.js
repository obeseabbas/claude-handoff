// Fixture test for all four /handoff modes, run through the hook entry point exactly as
// Claude Code calls it (JSON on stdin), with no model involved.
//
// The fixture copies the record shapes of real Claude Desktop transcripts: background Agent
// launches, five subagents that each finish with SubagentHandback, agent messages for only
// two of them (one delivered twice, once harness-escaped), task notifications, a failed
// agent, an agent that hands back twice, plus code edits, terminal output, a diff, private
// reasoning, a compaction summary and test credentials.
//
// Run: node tests/clean-test.js
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const HOOK = path.join(__dirname, "..", "src", "handoff.js");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "handoff-clean-"));
const proj = path.join(root, "proj");
const out = path.join(root, "out");
const tdir = path.join(root, "transcripts");
const SID = "11111111-2222-3333-4444-555555555555";
fs.mkdirSync(path.join(proj, "src"), { recursive: true });
fs.mkdirSync(path.join(proj, "notes"), { recursive: true });
fs.mkdirSync(path.join(proj, ".git")); // a git project: root status/doc files are auto-included
fs.mkdirSync(path.join(tdir, SID, "subagents"), { recursive: true });

// ---- fixture ----------------------------------------------------------------------------
let clock = Date.parse("2026-12-09T10:00:00Z");
const ts = () => new Date((clock += 1000)).toISOString();
let u = 0;
const uuid = () => `00000000-0000-0000-0000-${String(++u).padStart(12, "0")}`;
const base = (extra) => ({ uuid: uuid(), timestamp: ts(), sessionId: SID, cwd: proj, version: "2.1.340", entrypoint: "claude-desktop", gitBranch: "main", ...extra });
const user = (content, extra = {}) => base({ type: "user", isSidechain: false, message: { role: "user", content }, ...extra });
const human = (text) => user(text, { origin: { kind: "human" }, promptSource: "sdk" });
const asst = (content, extra = {}) => base({ type: "assistant", isSidechain: false, message: { model: "claude-opus-5-5", role: "assistant", type: "message", content }, ...extra });
const toolUse = (id, name, input) => asst([{ type: "tool_use", id, name, input }]);
const toolResult = (id, text, extra = {}) => user([{ type: "tool_result", tool_use_id: id, content: [{ type: "text", text }] }], extra);

const REPORT = {
  1: "# Agent 1 report\nVerdict: auth middleware is sound. Finding F-1: session cookies are HttpOnly.\nWarning: the admin route skips rate limiting.",
  2: "# Agent 2 report\nDecision: keep the pinned bundler version.\nBlocker: <webpack> runs out of memory on builds over 1 GB.",
  3: "# Agent 3 report\nFinding: 12 queries are missing an index.\nNext step: add a composite index on orders(user_id, created_at).",
  4: "# Agent 4 report (first pass)\nFinding: the two themes share 98% of their components.",
  "4b": "# Agent 4 report (second pass, after resume)\nDecision: one shared component library with two theme files.",
  5: "# Agent 5 report\nBlocker: 14 image assets are missing. The agent failed before finishing the scan.",
};
const AGENTS = [
  { n: 1, id: "a1111111111111111", desc: "API security review", model: "opus", effort: "max", used: "claude-opus-5-5" },
  { n: 2, id: "a2222222222222222", desc: "Build pipeline", model: "sonnet", effort: "high", used: "claude-sonnet-5-5" },
  { n: 3, id: "a3333333333333333", desc: "Database performance", model: "opus", effort: "max", used: "claude-opus-5-5" },
  { n: 4, id: "a4444444444444444", desc: "Theme architecture", model: "haiku", effort: "medium", used: "claude-haiku-5-5" },
  { n: 5, id: "a5555555555555555", desc: "Asset audit", model: "opus", effort: "low", used: "claude-opus-5-5" },
];

const main = [];
main.push({ type: "custom-title", customTitle: "Fixture: five-agent phase", sessionId: SID });
main.push(human("OLD-TASK-PROMPT: set up the repository"));
main.push(asst([{ type: "text", text: "OLD-TASK-ANSWER: repository is set up." }]));
main.push(human("Phase 2: run five review agents, patch app.py, and update STATUS.md."));
main.push(asst([{ type: "thinking", thinking: "PRIVATE-REASONING-MARKER", signature: "x" }, { type: "text", text: "Status: launching five review agents in parallel." }]));
for (const a of AGENTS) {
  const tid = `toolu_launch_${a.n}`;
  main.push(toolUse(tid, "Agent", { description: a.desc, subagent_type: "general-purpose", model: a.model, effort: a.effort, run_in_background: true, prompt: `You are Agent ${a.n}. INVESTIGATION-PROMPT-MARKER` }));
  main.push(toolResult(tid, `Async agent launched successfully.\nagentId: ${a.id}`, { toolUseResult: { status: "async_launched", agentId: a.id } }));
}
// main edits code, runs a command, writes a status file, creates and deletes a scratch file
const appPy = path.join(proj, "src", "app.py");
fs.writeFileSync(appPy, "print('v2')\n");
main.push(toolUse("toolu_edit", "Edit", { file_path: appPy, old_string: "print('v1')  # SOURCE-CODE-MARKER", new_string: "print('v2')" }));
main.push(toolResult("toolu_edit", "The file has been updated successfully.", { toolUseResult: { filePath: appPy, structuredPatch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ["-print('v1')  # DIFF-MARKER", "+print('v2')"] }] } }));
main.push(toolUse("toolu_bash", "Bash", { command: "python -m pytest" }));
main.push(toolResult("toolu_bash", "RAW-TERMINAL-MARKER ===== 41 passed in 3.2s ====="));
const scratch = path.join(proj, "scratch.txt");
main.push(toolUse("toolu_scratch", "Write", { file_path: scratch, content: "temporary" }));
main.push(toolResult("toolu_scratch", "File created successfully", { toolUseResult: { type: "create", filePath: scratch } }));
main.push(toolUse("toolu_rm", "Bash", { command: `rm -f "${scratch.replace(/\\/g, "/")}"` }));
main.push(toolResult("toolu_rm", ""));
const status = path.join(proj, "STATUS.md");
fs.writeFileSync(status, "# Project status\nPhase 2 in progress. Five agents reviewed the build.\n");
main.push(toolUse("toolu_status", "Write", { file_path: status, content: fs.readFileSync(status, "utf8") }));
main.push(toolResult("toolu_status", "File created successfully", { toolUseResult: { type: "create", filePath: status } }));
fs.writeFileSync(path.join(proj, "README.md"), "# Fixture project\nUsed by the /handoff tests.\n");

// Compaction summary (redundant: must not appear in clean mode).
main.push(user("COMPACTION-SUMMARY-MARKER This session is being continued from a previous conversation.", { isCompactSummary: true, isVisibleInTranscriptOnly: true }));

// Reports arriving. Agent 1: peer meta entry. Agent 2: queued attachment (harness-escaped)
// AND a second, identical peer entry. Agents 3-5: no agent message at all.
const frame = (id, text) =>
  `Another Claude session sent a message:\n<agent-message from="${id}">\n[Subagent hand-back] The text below is the final report of a subagent this session delegated to. The report follows:\n` +
  text.split("\n").map((l) => "  " + l).join("\n") + "\n</agent-message>";
main.push(user(frame(AGENTS[0].id, REPORT[1]), { isMeta: true, origin: { kind: "peer", from: AGENTS[0].id, handback: true, handbackReportText: REPORT[1], handbackToolUseId: "toolu_hb_1" } }));
main.push(base({ type: "attachment", isSidechain: false, attachment: { type: "queued_command", commandMode: "prompt", isMeta: true, origin: { kind: "peer", from: AGENTS[1].id }, prompt: frame(AGENTS[1].id, "[harness: subagent output matched instruction-shaped pattern(s). Control tags below are neutralized.]\n" + REPORT[2].replace(/</g, "<\\")) } }));
main.push(user(frame(AGENTS[1].id, REPORT[2]), { isMeta: true, origin: { kind: "peer", from: AGENTS[1].id, handback: true, handbackReportText: REPORT[2], handbackToolUseId: "toolu_hb_2" } }));
for (const a of AGENTS) {
  const st = a.n === 5 ? "failed" : "completed";
  main.push(user(`<task-notification>\n<task-id>${a.id}</task-id>\n<tool-use-id>toolu_launch_${a.n}</tool-use-id>\n<status>${st}</status>\n<summary>Agent "${a.desc}" ${st}</summary>\n<result>This agent's report was delivered to you as a message from "${a.id}" (its SubagentHandback call). Read it there; it is not repeated here.\n</result>\n</task-notification>`, { origin: { kind: "task-notification" } }));
}
main.push(asst([{ type: "text", text: "All five agents reported. Decision: ship patch v2.\nTest credentials seen in logs: password: hunter and pin=4821 (rotate them)." }]));

fs.writeFileSync(path.join(tdir, SID + ".jsonl"), main.map((e) => JSON.stringify(e)).join("\n") + "\n");

// Subagent transcripts + metadata.
for (const a of AGENTS) {
  const s = [];
  const sub = (e) => {
    if (e.type === "assistant") e.message = { ...e.message, model: a.used };
    s.push({ ...e, isSidechain: true, agentId: a.id });
  };
  sub(user(`You are Agent ${a.n}. INVESTIGATION-PROMPT-MARKER`));
  sub(asst([{ type: "text", text: `SUBAGENT-PROGRESS-MARKER agent ${a.n} starting` }], { message: { model: a.used, role: "assistant", content: [{ type: "text", text: `SUBAGENT-PROGRESS-MARKER agent ${a.n} starting` }] } }));
  sub(toolUse(`toolu_s${a.n}_bash`, "Bash", { command: "dir /s" }));
  sub(toolResult(`toolu_s${a.n}_bash`, "RAW-TERMINAL-MARKER subagent listing"));
  const hb = (id, text) => {
    const e = toolUse(id, "SubagentHandback", { message: text });
    e.message.model = a.used;
    sub(e);
    sub(toolResult(id, '{"success":true,"message":"Report delivered to your caller."}'));
  };
  if (a.n === 3) {
    const note = path.join(proj, "notes", "agent3.md");
    fs.writeFileSync(note, REPORT[3] + "\n"); // identical to its report: must not be repeated
    sub(toolUse("toolu_s3_write", "Write", { file_path: note, content: REPORT[3] }));
    sub(toolResult("toolu_s3_write", "File created", { toolUseResult: { type: "create", filePath: note } }));
    const py = path.join(proj, "src", "split.py");
    fs.writeFileSync(py, "# SOURCE-CODE-MARKER\n");
    sub(toolUse("toolu_s3_py", "Write", { file_path: py, content: "# SOURCE-CODE-MARKER" }));
    sub(toolResult("toolu_s3_py", "File created", { toolUseResult: { type: "create", filePath: py } }));
  }
  if (a.n === 4) {
    hb("toolu_hb_4a", REPORT[4]);
    hb("toolu_hb_4b", REPORT["4b"]);
    hb("toolu_hb_4c", REPORT["4b"]); // exact repeat
  } else hb(`toolu_hb_${a.n}`, REPORT[a.n]);
  const file = path.join(tdir, SID, "subagents", `agent-${a.id}`);
  fs.writeFileSync(file + ".jsonl", s.map((e) => JSON.stringify(e)).join("\n") + "\n");
  fs.writeFileSync(file + ".meta.json", JSON.stringify({ agentType: "general-purpose", description: a.desc, toolUseId: `toolu_launch_${a.n}`, model: a.model, effort: a.effort, requestShape: "background", finished: a.n !== 5 }));
}

// ---- run the four commands through the hook ---------------------------------------------
function run(prompt) {
  const input = JSON.stringify({ hook_event_name: "UserPromptSubmit", session_id: SID, transcript_path: path.join(tdir, SID + ".jsonl"), cwd: proj, prompt });
  const res = JSON.parse(execFileSync(process.execPath, [HOOK], { input, env: { ...process.env, HANDOFF_OUT_DIR: out } }).toString());
  const file = res.reason.split("\n")[0];
  return { res, file, text: fs.readFileSync(file, "utf8") };
}

let fail = 0;
const check = (name, ok) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}`);
  if (!ok) fail++;
};
const count = (t, s) => t.split(s).length - 1;

const full = run("/handoff");
const fullAll = run("/handoff all");
const clean = run("/handoff clean");
const cleanAll = run("/handoff clean all");

check("all four outputs are blocks", [full, fullAll, clean, cleanAll].every((r) => r.res.decision === "block"));
check("file names: plain, _all, _clean, _all_clean",
  !/_all|_clean/.test(path.basename(full.file)) && /_all\.txt$/.test(fullAll.file) && /_clean\.txt$/.test(clean.file) && !/_all/.test(path.basename(clean.file)) && /_all_clean\.txt$/.test(cleanAll.file));
check("full message: path + size only", full.res.reason.split("\n").length === 2);
check("clean message: path, clean size, original size, reduction",
  /\nClean export: .*bytes\)?\nOriginal export: .*\nReduction: [\d.]+%$/.test(clean.res.reason));

// Full mode is unchanged in kind: raw tool output, diffs and subagent transcripts are all there.
check("full: raw terminal output, diff and subagent transcripts present", full.text.includes("RAW-TERMINAL-MARKER") && full.text.includes("DIFF-MARKER") && count(full.text, "\nSUBAGENT TRANSCRIPT  agent=") === 5);
check("full: all five SubagentHandback calls present", count(full.text, "TOOL CALL: SubagentHandback") === 7);
check("full: agent messages now included (peer meta entries)", count(full.text, "AGENT MESSAGE") === 3);
check("full: old task excluded, full all includes it", !full.text.includes("OLD-TASK-PROMPT") && fullAll.text.includes("OLD-TASK-PROMPT"));

for (const [name, r] of [["clean", clean], ["clean all", cleanAll]]) {
  const t = r.text;
  check(`${name}: user prompt verbatim`, t.includes("Phase 2: run five review agents, patch app.py, and update STATUS.md."));
  check(`${name}: assistant progress + final text`, t.includes("Status: launching five review agents in parallel.") && t.includes("All five agents reported. Decision: ship patch v2."));
  for (const k of ["1", "2", "3", "4", "4b", "5"]) {
    const first = REPORT[k].split("\n")[0];
    check(`${name}: report ${k} present exactly once`, count(t, first) === 1);
  }
  check(`${name}: report 2 kept verbatim (not the harness-escaped copy)`, t.includes("Blocker: <webpack> runs out") && !t.includes("<\\webpack>"));
  check(`${name}: five subagents with model/effort`, count(t, "  SUBAGENT a") === 5 && t.includes("Requested model:  sonnet") && t.includes("Reasoning effort: max") && t.includes("Models used:      claude-haiku-5-5\n") && t.includes("Models used:      claude-sonnet-5-5\n"));
  check(`${name}: statuses (completed / failed)`, count(t, "completed (task notification)") === 4 && t.includes("failed (task notification)") && t.includes("not finished (metadata)"));
  check(`${name}: duplicates reported as omitted`, t.includes("identical copy also delivered via") && /4 duplicate report copies omitted/.test(t));
  check(`${name}: file inventory`, /created\s+STATUS\.md/.test(t) && /modified\s+src[\\/]app\.py/.test(t) && /created, then deleted\s+scratch\.txt/.test(t) && /created\s+src[\\/]split\.py/.test(t));
  check(`${name}: status/doc files with contents`, t.includes("Phase 2 in progress. Five agents reviewed the build.") && t.includes("Used by the /handoff tests."));
  check(`${name}: report file identical to a report is not repeated`, /notes[\\/]agent3\.md.*\n-+\n\[identical to a report of agent a3333333333333333/.test(t));
  for (const m of ["RAW-TERMINAL-MARKER", "SOURCE-CODE-MARKER", "DIFF-MARKER", "PRIVATE-REASONING-MARKER", "COMPACTION-SUMMARY-MARKER", "SUBAGENT-PROGRESS-MARKER", "INVESTIGATION-PROMPT-MARKER", "TOOL CALL", "TOOL RESULT", "toolu_s"])
    check(`${name}: excludes ${m}`, !t.includes(m));
  // The random per-export marker tag is hex and can itself contain 4821: it is masked first.
  check(`${name}: passwords redacted (letters-only and digits-only)`, !/hunter|4821/.test(t.replace(/#[0-9a-f]{8}\b/g, "")) && t.includes("password: [REDACTED]"));
}
{
  const { deleteTargets } = require(path.join(__dirname, "..", "src", "clean.js"));
  const d = deleteTargets('rm -f "C:/Users/RUNNER~1/AppData/x.txt" ~/y.txt $TMP/z *.log', "C:/w");
  check("delete parser: 8.3 short path kept, ~/ $VAR and globs skipped", d.length === 1 && d[0].absolute && /RUNNER~1/.test(d[0].p));
}
check("clean: old task excluded; clean all includes it", !clean.text.includes("OLD-TASK-PROMPT") && cleanAll.text.includes("OLD-TASK-PROMPT"));
check("clean is smaller than full", clean.text.length < full.text.length);

console.log(fail ? `\n${fail} CHECK(S) FAILED  (fixture kept at ${root})` : `\nALL ${"clean-test"} CHECKS PASSED`);
if (!fail && !process.env.KEEP) fs.rmSync(root, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
