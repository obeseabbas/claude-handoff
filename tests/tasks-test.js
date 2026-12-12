#!/usr/bin/env node
// Task ranges (v1.3.0): /handoff N exports the latest N tasks. Synthetic sessions only.
// The real clipboard is never touched: copy goes through tests/fixtures/clip-capture.js.
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const assert = require("assert");
const { spawnSync, execFileSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
const HANDOFF = path.join(ROOT, "src", "handoff.js");
const CAPTURE = path.join(__dirname, "fixtures", "clip-capture.js");
const H = require(HANDOFF);
const I = require("./fixtures/images");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "handoff-tasks-"));

let fail = 0, skipped = 0;
const check = (name, fn) => {
  try {
    const r = fn();
    if (typeof r === "string" && r.startsWith("skip")) { skipped++; console.log(`SKIP  ${name} (${r})`); } else console.log(`PASS  ${name}`);
  } catch (err) {
    fail++;
    console.log(`FAIL  ${name}: ${err.message}`);
  }
};

// ---- synthetic sessions ------------------------------------------------------------------
const SESSION = "5a3c9e1b-7d24-4f60-9b8a-2c6e0f4d1a87";
let nSession = 0;
function makeSession(build) {
  const base = fs.mkdtempSync(path.join(tmp, `s${nSession++}-`));
  const proj = path.join(base, "proj"), out = path.join(base, "out");
  fs.mkdirSync(proj); fs.mkdirSync(out); fs.mkdirSync(path.join(proj, ".git"));
  const tr = path.join(base, SESSION + ".jsonl");
  let n = 0;
  const ts = () => `2026-02-01T10:${String(Math.floor(n / 60)).padStart(2, "0")}:${String(n++ % 60).padStart(2, "0")}.000Z`;
  const lines = [];
  const add = (o) => { const e = { cwd: proj, sessionId: SESSION, timestamp: ts(), ...o }; lines.push(e); return e; };
  const api = {
    proj,
    prompt: (text) => add({ type: "user", message: { role: "user", content: text }, origin: { kind: "human" } }),
    promptBlocks: (blocks) => add({ type: "user", message: { role: "user", content: blocks }, origin: { kind: "human" } }),
    legacyPrompt: (text) => add({ type: "user", message: { role: "user", content: text } }), // older transcripts: no origin
    say: (text) => add({ type: "assistant", message: { model: "m", content: [{ type: "text", text }] } }),
    tool: (id, name, input) => add({ type: "assistant", message: { model: "m", content: [{ type: "tool_use", id, name, input }] } }),
    result: (id, content, extra = {}) => add({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content }] }, ...extra }),
    queued: (text) => add({ type: "attachment", attachment: { type: "queued_command", prompt: text, commandMode: "prompt", origin: { kind: "human" } } }),
    // As Claude Code records a background agent's report: a queued attachment from the harness.
    notification: (taskId, toolUseId, result) => add({ type: "attachment", attachment: { type: "queued_command", commandMode: "task-notification", origin: { kind: "task-notification" }, prompt: `<task-notification>\n<task-id>${taskId}</task-id>\n<tool-use-id>${toolUseId}</tool-use-id>\n<status>completed</status>\n<summary>Agent finished</summary>\n<result>${result}</result>\n</task-notification>` } }),
    meta: (text) => add({ type: "user", isMeta: true, message: { role: "user", content: text } }),
    system: (content, subtype) => add({ type: "system", subtype, content }),
    compact: () => { add({ type: "system", subtype: "compact_boundary", content: "Conversation compacted" }); add({ type: "user", isCompactSummary: true, message: { role: "user", content: "This session is being continued from a previous conversation. Summary: COMPACT-SUMMARY-TEXT" } }); },
    handoffCmd: (args) => add({ type: "user", message: { role: "user", content: `<command-message>handoff</command-message>\n<command-name>/handoff</command-name>\n<command-args>${args}</command-args>` } }),
    handoffTyped: (args) => add({ type: "user", message: { role: "user", content: `/handoff ${args}`.trim() }, origin: { kind: "human" } }),
    skill: (name) => add({ type: "user", isMeta: true, message: { role: "user", content: [{ type: "text", text: `Base directory for this skill: /skills/${name}\n\n# ${name}\nSKILL-EXPANSION-TEXT` }] } }),
    subagent: (agentId, toolUseId, entries) => {
      const dir = path.join(base, SESSION, "subagents");
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, `agent-${agentId}.meta.json`), JSON.stringify({ toolUseId, agentType: "general-purpose", description: "Check layout" }));
      fs.writeFileSync(path.join(dir, `agent-${agentId}.jsonl`), entries.map((e) => JSON.stringify({ cwd: proj, sessionId: SESSION, isSidechain: true, agentId, timestamp: ts(), ...e })).join("\n") + "\n");
    },
  };
  build(api);
  fs.writeFileSync(tr, lines.map((e) => JSON.stringify(e)).join("\n") + "\n");
  return { base, proj, out, tr };
}

function run(s, args, opts = {}) {
  const log = path.join(s.base, `clip-${Math.random().toString(16).slice(2)}.log`);
  const input = { hook_event_name: "UserPromptExpansion", command_name: "handoff", command_args: args, transcript_path: s.tr, cwd: s.proj, session_id: SESSION };
  const out = opts.out || s.out;
  if (!fs.existsSync(out)) fs.mkdirSync(out);
  const r = spawnSync(process.execPath, ["--require", CAPTURE, opts.handoff || HANDOFF], {
    input: JSON.stringify(input), encoding: "utf8", cwd: s.proj,
    env: { ...process.env, HANDOFF_OUT_DIR: out, HANDOFF_CLIP_LOG: log, TMP: s.base, TEMP: s.base, TMPDIR: s.base },
  });
  const o = JSON.parse(r.stdout);
  const file = o.reason.split("\n")[0];
  const exists = fs.existsSync(file) && fs.statSync(file).isFile();
  const clips = fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  return { o, reason: o.reason, file, text: exists ? fs.readFileSync(file, "utf8") : "", clips };
}

// Five tasks, with everything that must NOT count as a task in between.
const five = () => makeSession((s) => {
  s.prompt("TASK-ONE: build the login page");
  s.say("ANSWER-ONE done");
  s.tool("w1", "Write", { file_path: path.join(s.proj, "login.js"), content: "x" });
  s.result("w1", "File created");
  s.meta("<system-reminder>REMINDER-NOT-A-TASK</system-reminder>");
  s.prompt("TASK-TWO: add a password reset");
  s.say("ANSWER-TWO done");
  s.handoffCmd("clean");
  s.system("<command-name>/handoff</command-name> blocked by hook", "informational");
  s.handoffTyped("2");
  s.skill("review");
  s.prompt("TASK-THREE: write tests");
  s.tool("e1", "Edit", { file_path: path.join(s.proj, "reset.js"), old_string: "a", new_string: "b" });
  s.result("e1", "File updated");
  s.say("ANSWER-THREE done");
  s.prompt("TASK-FOUR: fix the flaky test");
  s.say("ANSWER-FOUR done");
  s.prompt("TASK-FIVE: update the docs");
  s.say("ANSWER-FIVE done");
});

const has = (t, ...words) => words.every((w) => t.includes(w));
const lacks = (t, ...words) => words.every((w) => !t.includes(w));

// ---- parser --------------------------------------------------------------------------------
check("parser: one positive whole number with any other words, in any order", () => {
  const m = (a) => H.detectMode({ hook_event_name: "UserPromptExpansion", command_name: "handoff", command_args: a });
  assert.deepStrictEqual(m("2"), { all: false, clean: false, copy: false, tasks: 2 });
  assert.deepStrictEqual(m("clean 3 copy"), { all: false, clean: true, copy: true, tasks: 3 });
  assert.deepStrictEqual(m("5 pdf clean"), { all: false, clean: true, copy: false, tasks: 5, format: "pdf" });
  assert.deepStrictEqual(m("clean 5 html"), { all: false, clean: true, copy: false, tasks: 5, format: "html" });
  assert.deepStrictEqual(m("9999"), { all: false, clean: false, copy: false, tasks: 9999 });
  const sub = (p) => H.detectMode({ hook_event_name: "UserPromptSubmit", prompt: p });
  assert.deepStrictEqual(sub("/handoff 4 clean"), { all: false, clean: true, copy: false, tasks: 4 });
  // Unchanged: no number means no tasks field.
  assert.deepStrictEqual(m("clean all"), { all: true, clean: true, copy: false });
});
check("parser: zero, negatives, decimals, signs, exponents, leading zeros, duplicates, all + N and oversized numbers are refused", () => {
  const m = (a) => H.detectMode({ hook_event_name: "UserPromptExpansion", command_name: "handoff", command_args: a });
  for (const a of ["0", "00", "-3", "+3", "3.5", ".5", "1e3", "0x10", "03", "3,000", "10000", "99999999999999999999999999999999", "2 2", "2 3", "all 3", "3 all", "clean all 2", "٣", "3tasks", "3 copy pdf 4", "1".repeat(300)]) {
    assert.strictEqual(m(a), "usage", JSON.stringify(a));
  }
});
check("parser: surrounding spaces do not count towards the length limit; Unicode digits are explained", () => {
  const m = (a) => H.detectMode({ hook_event_name: "UserPromptExpansion", command_name: "handoff", command_args: a });
  assert.deepStrictEqual(m("clean" + " ".repeat(250)), { all: false, clean: true, copy: false });
  assert.strictEqual(m("٣"), "usage");
  const s = five();
  assert.match(run(s, "٣").reason, /whole number from 1 to 9999/);
  assert.match(run(s, "x".repeat(300)).reason, /too long/);
});
check("parser: a huge argument is refused at once (no per-word work)", () => {
  const t0 = Date.now();
  assert.strictEqual(H.detectMode({ hook_event_name: "UserPromptExpansion", command_name: "handoff", command_args: "9 ".repeat(5e6) }), "usage");
  assert.ok(Date.now() - t0 < 1000, `${Date.now() - t0} ms`);
});
check("hook: an invalid number is explained, and the typed text is kept", () => {
  const s = five();
  for (const [a, why] of [["0", /whole number from 1 to 9999/], ["2.5", /whole number from 1 to 9999/], ["-1", /whole number/], ["3 4", /at most one number/], ["all 3", /either all .* or a number/]]) {
    const r = run(s, a);
    assert.match(r.reason, why, a);
    assert.match(r.reason, /Usage: .*\/handoff N/);
    assert.ok(!r.o.hookSpecificOutput, "prompt not suppressed");
  }
  assert.deepStrictEqual(fs.readdirSync(s.out), [], "nothing written");
});

// ---- ranges --------------------------------------------------------------------------------
check("/handoff 2: the latest two typed prompts and everything after them, in order", () => {
  const r = run(five(), "2");
  assert.ok(has(r.text, "TASK-FOUR", "ANSWER-FOUR", "TASK-FIVE", "ANSWER-FIVE"));
  assert.ok(lacks(r.text, "TASK-THREE", "TASK-TWO", "TASK-ONE"));
  assert.ok(r.text.indexOf("TASK-FOUR") < r.text.indexOf("ANSWER-FOUR") && r.text.indexOf("ANSWER-FOUR") < r.text.indexOf("TASK-FIVE"), "chronological");
  assert.match(r.text, /^Mode: +latest 2 tasks \(\/handoff 2\)$/m);
  assert.match(r.text, /^Tasks: +2 of 2 requested$/m);
  assert.match(path.basename(r.file), /_2tasks\.txt$/);
  assert.match(r.reason, /^Tasks: 2 \(the latest 2\)$/m);
});
check("/handoff 3: earlier /handoff commands, skill expansions, reminders and tool results are not tasks", () => {
  const r = run(five(), "3");
  assert.ok(has(r.text, "TASK-THREE", "TASK-FOUR", "TASK-FIVE") && lacks(r.text, "TASK-TWO", "ANSWER-TWO"));
  // If any of those had counted, the range would have started after TASK-TWO without TASK-THREE
  // being the third, or would have reached TASK-TWO.
  const r4 = run(five(), "4");
  assert.ok(has(r4.text, "TASK-TWO", "ANSWER-TWO") && lacks(r4.text, "TASK-ONE", "ANSWER-ONE"));
  assert.ok(lacks(r4.text, "\n/handoff 2\n"), "earlier /handoff command left out as before");
});
check("/handoff 9 with five tasks: all five, and the count says so", () => {
  const r = run(five(), "9");
  assert.ok(has(r.text, "TASK-ONE", "TASK-FIVE"));
  assert.match(r.text, /^Mode: +latest 5 tasks \(\/handoff 9\)$/m);
  assert.match(r.text, /^Tasks: +5 of 9 requested \(only 5 in this session\)$/m);
  assert.match(path.basename(r.file), /_5tasks\.txt$/);
  assert.match(r.reason, /^Tasks: 5 of 9 requested \(only 5 in this session\)$/m);
});
check("/handoff 1: same content as /handoff, plus the task count", () => {
  const s = five();
  const a = run(s, ""), b = run(s, "1");
  const strip = (t) => t.replace(/#[0-9a-f]{8}\b/g, "#TAG").replace(/^Exported: .*$/m, "").replace(/^Mode: .*$/m, "").replace(/^Tasks: .*\n/m, "");
  assert.strictEqual(strip(b.text), strip(a.text));
  assert.match(b.text, /^Mode: +latest 1 task \(\/handoff 1\)$/m);
  assert.match(path.basename(b.file), /_1task\.txt$/);
  assert.match(b.reason, /^Tasks: 1 \(the latest task\)$/m);
});
check("queued prompts belong to the task they joined: never counted, never doubled", () => {
  const s = makeSession((x) => {
    x.prompt("TASK-A start the build");
    x.tool("b1", "Bash", { command: "npm run build" });
    x.queued("QUEUED-WHILE-WORKING also lint it");
    x.result("b1", "built");
    x.say("ANSWER-A built and linted");
    x.prompt("TASK-B deploy");
    x.say("ANSWER-B deployed");
  });
  const one = run(s, "1");
  assert.ok(has(one.text, "TASK-B") && lacks(one.text, "QUEUED-WHILE-WORKING", "TASK-A"));
  const two = run(s, "2");
  assert.ok(has(two.text, "TASK-A", "QUEUED-WHILE-WORKING", "TASK-B"));
  assert.strictEqual(two.text.split("QUEUED-WHILE-WORKING").length - 1, 1, "queued prompt appears once");
  const three = run(s, "3");
  assert.match(three.text, /^Tasks: +2 of 3 requested \(only 2 in this session\)$/m, "queued prompt is not a task");
  const clean = run(s, "clean 2");
  assert.strictEqual(clean.text.split("QUEUED-WHILE-WORKING").length - 1, 1, "clean: once");
});
check("compaction: the summary is not a task, and ranges reach across the compaction", () => {
  const s = makeSession((x) => {
    x.prompt("TASK-BEFORE-COMPACTION");
    x.say("ANSWER-BEFORE");
    x.compact();
    x.prompt("TASK-AFTER-COMPACTION");
    x.say("ANSWER-AFTER");
  });
  const one = run(s, "1");
  assert.ok(has(one.text, "TASK-AFTER-COMPACTION") && lacks(one.text, "TASK-BEFORE-COMPACTION", "COMPACT-SUMMARY-TEXT"));
  const two = run(s, "2");
  assert.ok(has(two.text, "TASK-BEFORE-COMPACTION", "ANSWER-BEFORE", "TASK-AFTER-COMPACTION"));
  assert.match(two.text, /^Tasks: +2 of 2 requested$/m);
  const three = run(s, "3");
  assert.match(three.text, /^Tasks: +2 of 3 requested/m, "summary not counted");
});
check("built-in commands (/model, /compact, /clear) are never tasks, even if marked as typed; skill commands are", () => {
  const cmd = (name) => `<command-message>${name}</command-message>\n<command-name>/${name}</command-name>\n<command-args></command-args>`;
  const s = makeSession((x) => {
    x.prompt("TASK-A first");
    x.say("a");
    x.prompt(cmd("model"));
    x.meta("<local-command-stdout>Set model to m</local-command-stdout>");
    x.prompt(cmd("compact"));
    x.compact();
    x.prompt(cmd("clear"));
    x.prompt(cmd("caveman"));
    x.say("SKILL-RAN");
    x.prompt("TASK-B second");
    x.say("b");
  });
  const r = run(s, "3");
  assert.match(r.text, /^Tasks: +3 of 3 requested$/m);
  assert.ok(has(r.text, "TASK-A", "SKILL-RAN", "TASK-B"), "the skill command counts, the built-ins do not");
  const two = run(s, "2");
  assert.ok(lacks(two.text, "TASK-A") && has(two.text, "SKILL-RAN", "TASK-B"));
});
check("older transcripts without origin fields: the same counting", () => {
  const s = makeSession((x) => {
    x.legacyPrompt("LEGACY-ONE");
    x.say("a");
    x.meta("<task-notification><task-id>z</task-id><status>completed</status></task-notification>");
    x.legacyPrompt("<command-message>handoff</command-message><command-name>/handoff</command-name>");
    x.legacyPrompt("LEGACY-TWO");
    x.say("b");
  });
  const r = run(s, "5");
  assert.match(r.text, /^Tasks: +2 of 5 requested/m);
  assert.ok(has(r.text, "LEGACY-ONE", "LEGACY-TWO"));
});

// ---- clean mode, subagents, files, images ------------------------------------------------
const withAgent = () => makeSession((x) => {
  x.prompt("TASK-1 check the layout in the background");
  x.tool("ag1", "Agent", { description: "Check layout", prompt: "SUBAGENT-PROMPT check the layout", subagent_type: "general-purpose", run_in_background: true });
  x.result("ag1", "Async agent launched successfully. agentId: a1b2c3", { toolUseResult: { status: "async_launched", agentId: "a1b2c3" } });
  // The subagent works in the background during task 1 (its own transcript, its own times).
  x.subagent("a1b2c3", "ag1", [
    { type: "user", message: { role: "user", content: "SUBAGENT-PROMPT check the layout" } },
    { type: "assistant", message: { model: "m", content: [{ type: "text", text: "SUBAGENT-WORKING-NOTE measuring" }] } },
  ]);
  x.tool("w1", "Write", { file_path: path.join(x.proj, "REPORT.md"), content: "# Report" });
  x.result("w1", "File created");
  x.say("ANSWER-1 started the check");
  x.prompt("TASK-2 meanwhile, rename the button");
  x.tool("e2", "Edit", { file_path: path.join(x.proj, "button.js"), old_string: "a", new_string: "b" });
  x.result("e2", "File updated");
  x.notification("a1b2c3", "ag1", "SUBAGENT-FINAL-REPORT: the header overflows at 375 px");
  x.say("ANSWER-2 renamed; the layout check reported an overflow");
  x.prompt("TASK-3 fix the overflow");
  x.say("ANSWER-3 fixed");
});
check("clean: a subagent launched before the range and reporting inside it keeps its report", () => {
  const s = withAgent();
  fs.writeFileSync(path.join(s.proj, "REPORT.md"), "# Report\nREPORT-FILE-CONTENT");
  const r2 = run(s, "clean 2");
  assert.ok(has(r2.text, "TASK-2", "TASK-3", "SUBAGENT-FINAL-REPORT") && lacks(r2.text, "TASK-1"), "report delivered in range");
  const r3 = run(s, "clean 3");
  assert.ok(has(r3.text, "TASK-1", "SUBAGENT-FINAL-REPORT", "Check layout"), "launch and report");
  assert.strictEqual(r3.text.split("SUBAGENT-FINAL-REPORT").length - 1, 1, "report once");
  assert.match(r3.text, /^Mode: +latest 3 tasks, clean \(\/handoff clean 3\)$/m);
  assert.match(r3.text, /^Tasks: +3 of 3 requested$/m);
  assert.match(path.basename(r3.file), /_3tasks_clean\.txt$/);
});
check("full: the subagent's transcript is included when its launch is in the range", () => {
  const s = withAgent();
  const r3 = run(s, "3");
  assert.ok(has(r3.text, "SUBAGENT-WORKING-NOTE", "SUBAGENT-FINAL-REPORT"));
  const r2 = run(s, "2");
  assert.ok(has(r2.text, "SUBAGENT-FINAL-REPORT"), "the delivered report is in the range");
  assert.ok(lacks(r2.text, "SUBAGENT-WORKING-NOTE"), "its work before the range is not (same rule as /handoff)");
});
check("clean: the file inventory and report files cover the whole range", () => {
  const s = withAgent();
  fs.writeFileSync(path.join(s.proj, "REPORT.md"), "# Report\nREPORT-FILE-CONTENT");
  fs.writeFileSync(path.join(s.proj, "button.js"), "b");
  const r1 = run(s, "clean");
  assert.ok(lacks(r1.text, "REPORT.md", "button.js"), "latest task only: no files");
  const r2 = run(s, "clean 2");
  assert.ok(has(r2.text, "button.js") && lacks(r2.text, "REPORT-FILE-CONTENT"));
  const r3 = run(s, "clean 3");
  assert.ok(has(r3.text, "button.js", "REPORT.md", "REPORT-FILE-CONTENT"));
});
check("clean 3 copy: the clipboard (captured) receives exactly the saved file", () => {
  if (!H.clipboardProgram().file) return "skip: no clipboard program here (a desktop without a graphical session)";
  const s = withAgent();
  const r = run(s, "clean 3 copy");
  assert.strictEqual(r.clips.length, 1);
  const c = r.clips[0], b = Buffer.from(c.input, "base64");
  const text = /clip\.exe$/i.test(c.file) ? b.toString("utf16le").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n") : b.toString("utf8");
  assert.strictEqual(text, r.text.replace(/\r\n/g, "\n"));
  assert.match(r.reason, /^Tasks: 3 \(the latest 3\)$/m);
  assert.match(r.reason, /Copied to the clipboard/);
});
check("clean 2 html: images from every task in the range, none from before it", () => {
  const img = (tag) => ({ type: "image", source: { type: "base64", media_type: "image/png", data: I.png(40 + tag, 30).toString("base64") } });
  const s = makeSession((x) => {
    x.promptBlocks([{ type: "text", text: "TASK-I1 here is the old mockup" }, img(1)]);
    x.say("ok");
    x.promptBlocks([{ type: "text", text: "TASK-I2 here is the new mockup" }, img(2)]);
    x.say("ok");
    x.promptBlocks([{ type: "text", text: "TASK-I3 and the icon" }, img(3)]);
    x.say("ok");
  });
  const r = run(s, "clean 2 html");
  assert.ok(r.file.endsWith("_2tasks_clean.html"), r.file);
  assert.ok(has(r.text, "TASK-I2", "TASK-I3") && lacks(r.text, "TASK-I1"));
  assert.strictEqual((r.text.match(/<img /g) || []).length, 2, "two images");
  assert.match(r.reason, /Images: 2 unique images embedded/);
  assert.match(r.reason, /^Tasks: 2 \(the latest 2\)$/m);
  assert.match(r.reason, /not redacted/i);
  const all = run(s, "clean all html");
  assert.strictEqual((all.text.match(/<img /g) || []).length, 3);
});
check("clean 5 pdf with no browser: falls back to HTML, and still reports the tasks", () => {
  if (process.platform !== "win32") return "skip: browser locations are fixed system folders on this platform";
  const s = five();
  const log = path.join(s.base, "c.log");
  const input = { hook_event_name: "UserPromptExpansion", command_name: "handoff", command_args: "clean 5 pdf", transcript_path: s.tr, cwd: s.proj, session_id: SESSION };
  const r = spawnSync(process.execPath, [HANDOFF], { input: JSON.stringify(input), encoding: "utf8", env: { ...process.env, HANDOFF_OUT_DIR: s.out, HANDOFF_CLIP_LOG: log, ProgramFiles: "C:\\Nowhere", "ProgramFiles(x86)": "C:\\Nowhere", ProgramW6432: "C:\\Nowhere", TMP: s.base, TEMP: s.base } });
  const reason = JSON.parse(r.stdout).reason;
  assert.ok(reason.split("\n")[0].endsWith("_5tasks_clean.html"), reason);
  assert.match(reason, /^Tasks: 5 \(the latest 5\)$/m);
  assert.match(reason, /PDF was NOT created/);
});
check("CLI: --tasks N, and --tasks with --all refused", () => {
  const s = five();
  const r = spawnSync(process.execPath, [HANDOFF, "--transcript", s.tr, "--cwd", s.proj, "--out", s.out, "--tasks", "2"], { encoding: "utf8" });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /_2tasks\.txt/);
  for (const bad of [["--tasks", "0"], ["--tasks", "2.5"], ["--tasks", "2", "--all"], ["--tasks"], ["--tasks=3"]]) {
    const b = spawnSync(process.execPath, [HANDOFF, "--transcript", s.tr, "--cwd", s.proj, "--out", s.out, ...bad], { encoding: "utf8" });
    assert.strictEqual(b.status, 1, bad.join(" "));
  }
});

// ---- the existing commands are unchanged -------------------------------------------------
check("the 12 text, copy and html commands without a number give the same export as v1.2.0 (tags, times and sizes masked)", () => {
  // v1.2.0's source from git, when the repository has it.
  let ref = null;
  const dir = path.join(tmp, "v120");
  try {
    fs.mkdirSync(dir);
    for (const f of ["handoff.js", "clean.js", "media.js"]) fs.writeFileSync(path.join(dir, f), execFileSync("git", ["show", `v1.2.0:src/${f}`], { cwd: ROOT, maxBuffer: 64 << 20 }));
    ref = path.join(dir, "handoff.js");
  } catch (e) {
    if (process.env.CI) throw new Error("v1.2.0 must be available from git in CI (checkout with fetch-depth: 0): " + e.message);
    return "skip: v1.2.0 is not available from git here";
  }
  const norm = (t, f) => t.replace(/#[0-9a-f]{8}\b/g, "#TAG").replace(/\d{4}-\d\d-\d\d \d\d-\d\d-\d\d/g, "TIME").replace(/^Exported: .*$/m, "Exported:").replace(/"Exported:[^"]*"/g, "").replace(f, "FILE");
  for (const fmt of ["", "copy", "html"]) for (const clean of ["", "clean"]) for (const all of ["", "all"]) {
    const a = [clean, all, fmt].filter(Boolean).join(" ");
    const s = withAgent();
    const now = run(s, a), old = run(s, a, { handoff: ref, out: path.join(s.base, "out-v120") });
    assert.strictEqual(path.extname(now.file), path.extname(old.file), a);
    assert.strictEqual(path.basename(now.file).replace(/_\d{4}-\d\d-\d\d_\d\d-\d\d-\d\d/, ""), path.basename(old.file).replace(/_\d{4}-\d\d-\d\d_\d\d-\d\d-\d\d/, ""), "file name: " + a);
    assert.strictEqual(norm(now.text, now.file), norm(old.text, old.file), "content: /handoff " + a);
    assert.strictEqual(now.reason.split("\n").slice(1).join("\n").replace(/\d[\d,.]* (?:KB|MB|bytes)[^\n]*/g, "SIZE"), old.reason.split("\n").slice(1).join("\n").replace(/\d[\d,.]* (?:KB|MB|bytes)[^\n]*/g, "SIZE"), "message: " + a);
    assert.strictEqual(now.clips.length, old.clips.length, "clipboard: " + a);
  }
  // pdf: the same file name and message shape (printing itself is covered by media-test).
});

try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch {}
if (fail) { console.log(`\n${fail} tasks-test CHECK(S) FAILED`); process.exit(1); }
console.log(`\nALL tasks-test CHECKS PASSED${skipped ? ` (${skipped} skipped)` : ""}`);
