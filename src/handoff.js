#!/usr/bin/env node
// /handoff — deterministic transcript exporter for Claude Code.
//
// Runs as a UserPromptSubmit (and UserPromptExpansion) hook. For any prompt other than
// `/handoff [clean] [all]` it exits 0 with no output, so the prompt goes on untouched.
// For /handoff it reads the session's JSONL transcript, writes one UTF-8 .txt file to
// "<Desktop>/Claude Handoffs" (or $HANDOFF_OUT_DIR), and blocks the prompt, so no model
// request is made. Clean mode lives in clean.js.
//
// No dependencies beyond Node's standard library.
//
// Direct use:  node handoff.js --transcript <file.jsonl> [--all] [--clean] [--out <dir>] [--cwd <dir>]
"use strict";

const fs = require("fs");
const path = require("path");
const os = require("os");
const { execFileSync } = require("child_process");

const HANDOFF_RE = /^\s*\/handoff(?:\s+(\S[\s\S]*?))?\s*$/i;
const HANDOFF_ANYWHERE_RE = /(^\s*\/handoff\b)|(<command-name>\s*\/?handoff\s*<\/command-name>)/i;

// ---------------------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------------------

let handoffDetected = false;
let hookEvent = "UserPromptSubmit";

function main() {
  const argv = process.argv.slice(2);
  if (argv.includes("--transcript")) return cli(argv);

  let raw = "";
  try {
    raw = fs.readFileSync(0, "utf8");
  } catch {
    return; // no stdin: nothing to do
  }
  let input;
  try {
    input = JSON.parse(raw.replace(/^﻿/, ""));
  } catch {
    return; // not hook input: let the prompt through
  }

  hookEvent = input.hook_event_name;
  const mode = detectMode(input);
  if (mode === null) return; // not a /handoff prompt: exit 0, no output
  handoffDetected = true;

  if (mode === "usage") {
    return block(
      "Usage: /handoff (latest task) | /handoff all (entire session) | /handoff clean (latest task, compact) | /handoff clean all (entire session, compact)"
    );
  }

  try {
    const result = exportHandoff({
      transcriptPath: input.transcript_path,
      cwd: input.cwd || process.cwd(),
      sessionId: input.session_id,
      all: mode.all,
      clean: mode.clean,
    });
    block(resultMessage(result));
  } catch (err) {
    block(`/handoff failed: ${err && err.message ? err.message : String(err)}`);
  }
}

function resultMessage(r) {
  if (!r.clean) return `${r.file}\n${formatSize(r.bytes)}`;
  const head = `${r.file}\nClean export: ${formatSize(r.bytes)}\nOriginal export: ${formatSize(r.fullBytes)}\n`;
  if (r.fullBytes && r.bytes <= r.fullBytes) return head + `Reduction: ${(100 * (1 - r.bytes / r.fullBytes)).toFixed(1)}%`;
  const more = r.fullBytes ? (100 * (r.bytes / r.fullBytes - 1)).toFixed(1) : "100.0";
  return head + `Reduction: none (clean is ${more}% larger: it adds the current project status/documentation files)`;
}

// Returns null (not /handoff), "usage" (bad arguments) or { all, clean }.
function parseArgs(args) {
  const words = String(args || "").trim().toLowerCase().split(/\s+/).filter(Boolean);
  const mode = { all: false, clean: false };
  for (const w of words) {
    if (w === "all" && !mode.all) mode.all = true;
    else if (w === "clean" && !mode.clean) mode.clean = true;
    else return "usage";
  }
  return mode;
}

function detectMode(input) {
  const event = input.hook_event_name;
  if (event === "UserPromptExpansion") {
    if (String(input.command_name || "").replace(/^\//, "").toLowerCase() !== "handoff") return null;
    return parseArgs(input.command_args);
  }
  const prompt = typeof input.prompt === "string" ? input.prompt : "";
  const m = HANDOFF_RE.exec(prompt);
  if (!m) return null;
  return parseArgs(m[1]);
}

function block(reason) {
  const out = { decision: "block", reason };
  // suppressOriginalPrompt belongs to UserPromptSubmit; UserPromptExpansion takes the plain block.
  if (hookEvent !== "UserPromptExpansion") out.hookSpecificOutput = { hookEventName: "UserPromptSubmit", suppressOriginalPrompt: true };
  process.stdout.write(JSON.stringify(out));
}

function cli(argv) {
  const get = (k) => {
    const i = argv.indexOf(k);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  try {
    const result = exportHandoff({
      transcriptPath: get("--transcript"),
      cwd: get("--cwd") || process.cwd(),
      all: argv.includes("--all"),
      clean: argv.includes("--clean"),
      outDir: get("--out"),
    });
    process.stdout.write(resultMessage(result) + "\n");
  } catch (err) {
    process.stderr.write(`handoff: ${err.message}\n`);
    process.exitCode = 1;
  }
}

// ---------------------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------------------

function exportHandoff({ transcriptPath, cwd, sessionId, all, clean, outDir }) {
  if (!transcriptPath || !fs.existsSync(transcriptPath)) {
    throw new Error(`transcript not found: ${transcriptPath || "(none given)"}`);
  }
  const entries = readJsonl(transcriptPath);
  sessionId = sessionId || path.basename(transcriptPath, ".jsonl");
  const subagents = loadSubagents(transcriptPath);

  // Pick the slice to export.
  let start = 0;
  if (!all) {
    start = -1;
    for (let i = entries.length - 1; i >= 0; i--) {
      if (isGenuinePrompt(entries[i])) {
        start = i;
        break;
      }
    }
    if (start < 0) throw new Error("no user prompt found in this session yet");
  }
  const slice = entries.slice(start);
  const startTs = firstTimestamp(slice);
  const endTs = lastTimestamp(slice);

  const ctx = { subagents, renderedAgents: new Set(), touchedFiles: new Map(), depth: 0 };
  const body = [];
  renderEntries(slice, ctx, body);

  // Subagents that ran in this range but could not be tied to a tool call.
  const orphans = [...subagents.values()]
    .flat()
    .filter((a) => !ctx.renderedAgents.has(a.file))
    .filter((a) => all || (a.startTs && startTs && a.startTs >= startTs))
    .sort((a, b) => String(a.startTs).localeCompare(String(b.startTs)));
  for (const a of orphans) renderSubagent(a, ctx, body);

  // Text-based reports written or edited in this range: their current contents.
  const reports = collectReports(ctx.touchedFiles);

  const project = projectName(cwd, entries);
  const header = [
    "CLAUDE CODE HANDOFF",
    `Mode:        ${all ? "entire session (/handoff all)" : "latest task (/handoff)"}`,
    `Project:     ${project}`,
    `Directory:   ${cwd}`,
    `Session:     ${sessionId}`,
    `Range:       ${startTs || "?"}  ->  ${endTs || "?"}`,
    `Exported:    ${new Date().toISOString()}`,
    `Transcript:  ${transcriptPath}`,
    "Notes:       Private reasoning blocks are excluded. Values that look like credentials or",
    "             secrets are replaced with [REDACTED]. Everything else is verbatim, in order.",
    "",
  ];

  let text = header.join("\n") + "\n" + body.join("\n");
  if (reports.length) {
    text += "\n\n" + bar("=") + "\nREPORT FILES WRITTEN OR EDITED IN THIS RANGE (current contents)\n" + bar("=") + "\n";
    for (const r of reports) {
      text += `\n${bar("-")}\nFILE: ${r.path}\n${bar("-")}\n${r.note ? r.note + "\n" : r.content.replace(/\s*$/, "") + "\n"}`;
    }
  }
  text += "\n" + bar("=") + "\nEND OF HANDOFF\n";
  text = redact(text);

  // Clean mode: the full export above is built in memory only, for the size comparison.
  let fullBytes = null;
  if (clean) {
    fullBytes = Buffer.byteLength(text, "utf8");
    text = redact(
      require("./clean").buildClean({
        entries, slice, subagents, all, cwd, project, sessionId, transcriptPath, startTs, endTs,
        helpers: { readJsonl, textOf, renderBlocks, isGenuinePrompt, isHandoffText, bar, formatSize, REPORT_EXT, SECRET_NAME },
      })
    );
  }

  const dir = outDir || process.env.HANDOFF_OUT_DIR || path.join(desktopDir(), "Claude Handoffs");
  fs.mkdirSync(dir, { recursive: true });
  const file = uniqueFile(dir, `${safeName(project)}_${stamp(new Date())}${all ? "_all" : ""}${clean ? "_clean" : ""}`);
  fs.writeFileSync(file, text, { encoding: "utf8", flag: "wx" });
  return { file, bytes: fs.statSync(file).size, clean: !!clean, fullBytes };
}

// ---------------------------------------------------------------------------------------
// Transcript reading
// ---------------------------------------------------------------------------------------

function readJsonl(file) {
  const out = [];
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      /* partial last line while being written: skip */
    }
  }
  return out;
}

// Map of launching tool_use id -> [{file, meta, startTs}], from <session>/subagents/**.
function loadSubagents(transcriptPath) {
  const map = new Map();
  const root = path.join(path.dirname(transcriptPath), path.basename(transcriptPath, ".jsonl"), "subagents");
  if (!fs.existsSync(root)) return map;
  const files = [];
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/^agent-.*\.jsonl$/.test(e.name)) files.push(p);
    }
  })(root);
  for (const file of files) {
    let meta = {};
    try {
      meta = JSON.parse(fs.readFileSync(file.replace(/\.jsonl$/, ".meta.json"), "utf8"));
    } catch {}
    let startTs = null;
    try {
      const fd = fs.openSync(file, "r");
      const buf = Buffer.alloc(65536);
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      fs.closeSync(fd);
      const m = /"timestamp":"([^"]+)"/.exec(buf.toString("utf8", 0, n));
      if (m) startTs = m[1];
    } catch {}
    const key = meta.toolUseId || `__orphan__${file}`;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push({ file, meta, startTs, id: path.basename(file, ".jsonl").replace(/^agent-/, "") });
  }
  return map;
}

function textOf(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((b) => b && b.type === "text")
    .map((b) => b.text)
    .join("\n");
}

function isHandoffText(t) {
  return HANDOFF_ANYWHERE_RE.test(t || "");
}

// A prompt the human typed: the boundary of a task. Not tool results, not harness
// messages, not background reports, not earlier /handoff commands.
function isGenuinePrompt(e) {
  if (!e || e.type !== "user" || e.isSidechain || e.isMeta || e.isCompactSummary) return false;
  const c = e.message && e.message.content;
  if (Array.isArray(c) && c.some((b) => b && b.type === "tool_result")) return false;
  const t = textOf(c);
  if (isHandoffText(t)) return false;
  if (e.origin && e.origin.kind) return e.origin.kind === "human";
  const s = t.trimStart();
  if (!s && !(Array.isArray(c) && c.length)) return false;
  return !/^<(task-notification|agent-message|local-command-|command-name|command-message|system-reminder|fork-boilerplate)/.test(s) &&
    !/^\[Request interrupted/.test(s);
}

function firstTimestamp(list) {
  for (const e of list) if (e.timestamp) return e.timestamp;
  return null;
}
function lastTimestamp(list) {
  for (let i = list.length - 1; i >= 0; i--) if (list[i].timestamp) return list[i].timestamp;
  return null;
}

// ---------------------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------------------

function bar(ch) {
  return ch.repeat(88);
}

function head(body, ctx, label, ts) {
  const pad = ctx.depth ? `[subagent L${ctx.depth}] ` : "";
  body.push("", `${"-".repeat(4)} ${pad}${label}${ts ? `  [${ts}]` : ""} ${"-".repeat(4)}`);
}

function renderEntries(list, ctx, body) {
  for (const e of list) {
    try {
      renderEntry(e, ctx, body);
    } catch (err) {
      body.push(`[entry could not be rendered: ${err.message}]`);
    }
  }
}

function renderEntry(e, ctx, body) {
  if (e.type === "user") return renderUser(e, ctx, body);
  if (e.type === "assistant") return renderAssistant(e, ctx, body);
  if (e.type === "system") {
    const c = typeof e.content === "string" ? e.content : "";
    if (!c.trim() || isHandoffText(c) || /handoff/i.test(c) && /UserPromptSubmit|hook/i.test(c)) return;
    head(body, ctx, `SYSTEM${e.subtype ? " (" + e.subtype + ")" : ""}`, e.timestamp);
    body.push(c);
    return;
  }
  if (e.type === "attachment" && e.attachment && e.attachment.type === "queued_command") {
    const p = e.attachment.prompt;
    const t = typeof p === "string" ? p : textOf(p);
    if (!t || isHandoffText(t)) return;
    head(body, ctx, labelForUserText(t, "QUEUED MESSAGE"), e.timestamp);
    body.push(t);
  }
  // Everything else (environment snapshots, API bookkeeping, file-history snapshots,
  // system-reminder attachments) is harness metadata, not conversation.
}

function labelForUserText(t, fallback) {
  const s = t.trimStart();
  if (s.startsWith("<task-notification")) return "BACKGROUND TASK NOTIFICATION";
  if (/^(Another Claude session sent a message:\s*)?<agent-message/.test(s)) return "AGENT MESSAGE (subagent / other session report)";
  if (s.startsWith("<local-command-stdout") || s.startsWith("<local-command-stderr")) return "COMMAND OUTPUT";
  if (s.startsWith("<command-name") || s.startsWith("<command-message")) return "SLASH COMMAND";
  if (s.startsWith("<bash-input")) return "USER SHELL COMMAND";
  if (s.startsWith("<bash-stdout") || s.startsWith("<bash-stderr")) return "USER SHELL OUTPUT";
  return fallback;
}

function renderUser(e, ctx, body) {
  const c = e.message && e.message.content;
  // Injected reminders / expanded skill bodies are skipped; messages from subagents and
  // other sessions (recorded as meta entries with origin.kind "peer") are kept.
  if (e.isMeta && !(e.origin && e.origin.kind === "peer")) return;
  if (Array.isArray(c) && c.some((b) => b && b.type === "tool_result")) {
    for (const b of c) {
      if (b.type !== "tool_result") continue;
      head(body, ctx, `TOOL RESULT${b.is_error ? " (error)" : ""}  id=${b.tool_use_id}`, e.timestamp);
      body.push(renderBlocks(b.content));
    }
    renderFileChange(e.toolUseResult, ctx, body);
    return;
  }
  const t = typeof c === "string" ? c : renderBlocks(c);
  if (isHandoffText(t)) return;
  if (!t.trim()) return;
  let label;
  if (e.isCompactSummary) label = "CONTEXT COMPACTION SUMMARY";
  else if (ctx.depth) label = "SUBAGENT PROMPT / INPUT";
  else if (isGenuinePrompt(e)) label = "USER PROMPT";
  else label = labelForUserText(t, "USER MESSAGE");
  if (label === "USER PROMPT") body.push("", bar("="));
  head(body, ctx, label, e.timestamp);
  body.push(t);
}

function renderAssistant(e, ctx, body) {
  const c = e.message && e.message.content;
  const blocks = typeof c === "string" ? [{ type: "text", text: c }] : Array.isArray(c) ? c : [];
  for (const b of blocks) {
    if (!b) continue;
    if (b.type === "thinking" || b.type === "redacted_thinking") continue; // private reasoning
    if (b.type === "text") {
      if (!b.text || !b.text.trim()) continue;
      head(body, ctx, "ASSISTANT", e.timestamp);
      body.push(b.text);
    } else if (b.type === "tool_use" || b.type === "server_tool_use") {
      head(body, ctx, `TOOL CALL: ${b.name}  id=${b.id}`, e.timestamp);
      body.push(renderInput(b.input));
      noteTouchedFiles(b, ctx);
      const agents = ctx.subagents.get(b.id);
      if (agents) for (const a of agents) renderSubagent(a, ctx, body);
    } else if (b.type === "web_search_tool_result" || /_tool_result$/.test(b.type || "")) {
      head(body, ctx, `TOOL RESULT (${b.type})  id=${b.tool_use_id || ""}`, e.timestamp);
      body.push(renderBlocks(b.content));
    } else {
      head(body, ctx, `ASSISTANT BLOCK (${b.type})`, e.timestamp);
      body.push(JSON.stringify(b, null, 2));
    }
  }
}

function renderSubagent(a, ctx, body) {
  if (ctx.renderedAgents.has(a.file)) return;
  ctx.renderedAgents.add(a.file);
  const m = a.meta || {};
  const title = [m.agentType, m.description].filter(Boolean).join(" — ");
  body.push("", bar("~"), `SUBAGENT TRANSCRIPT  agent=${a.id}${title ? "  (" + title + ")" : ""}${m.toolUseId ? "  launched by id=" + m.toolUseId : ""}`, bar("~"));
  const inner = { ...ctx, depth: ctx.depth + 1 };
  renderEntries(readJsonl(a.file), inner, body);
  body.push("", bar("~"), `END SUBAGENT TRANSCRIPT  agent=${a.id}`, bar("~"));
}

function renderBlocks(content) {
  if (content == null) return "";
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return JSON.stringify(content, null, 2);
  return content
    .map((b) => {
      if (!b) return "";
      if (b.type === "text") return b.text;
      if (b.type === "image") return `[image: ${(b.source && b.source.media_type) || "binary"} — not included]`;
      if (b.type === "document") return `[document: ${(b.source && b.source.media_type) || "binary"} — not included]`;
      if (b.type === "tool_reference") return `[tool reference: ${b.tool_name || ""}]`;
      return JSON.stringify(b, null, 2);
    })
    .join("\n");
}

// Tool input: multi-line strings printed raw (readable edits/commands), the rest as JSON.
function renderInput(input) {
  if (input == null || typeof input !== "object") return String(input);
  const lines = [];
  for (const [k, v] of Object.entries(input)) {
    if (typeof v === "string" && v.includes("\n")) lines.push(`${k}:`, v, `<<end ${k}>>`);
    else lines.push(`${k}: ${typeof v === "string" ? v : JSON.stringify(v, null, 2)}`);
  }
  return lines.join("\n");
}

function renderFileChange(r, ctx, body) {
  if (!r || typeof r !== "object" || !r.filePath) return;
  if (Array.isArray(r.structuredPatch) && r.structuredPatch.length) {
    head(body, ctx, `FILE CHANGE (diff): ${r.filePath}`, null);
    const out = [`--- ${r.filePath}`, `+++ ${r.filePath}`];
    for (const h of r.structuredPatch) {
      out.push(`@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@`);
      for (const l of h.lines || []) out.push(l);
    }
    body.push(out.join("\n"));
  } else if (r.type === "create") {
    head(body, ctx, `FILE CHANGE: created ${r.filePath}`, null);
    body.push("(full contents are in the tool call above)");
  }
}

// ---------------------------------------------------------------------------------------
// Report files
// ---------------------------------------------------------------------------------------

const REPORT_EXT = new Set([".md", ".markdown", ".txt", ".log", ".csv", ".tsv", ".rst", ".adoc", ".html", ".htm", ".json", ".yaml", ".yml", ".xml"]);
const SECRET_NAME = /(^\.env)|credential|secret|password|token|\.pem$|\.key$|id_rsa|\.p12$|\.pfx$/i;

function noteTouchedFiles(b, ctx) {
  const i = b.input || {};
  const add = (p) => {
    if (typeof p === "string" && p) ctx.touchedFiles.set(path.resolve(p), true);
  };
  if (/^(Write|Edit|MultiEdit|NotebookEdit)$/.test(b.name)) add(i.file_path || i.notebook_path);
  if (b.name === "SendUserFile" && Array.isArray(i.files)) i.files.forEach(add);
}

function collectReports(touched) {
  const out = [];
  for (const p of touched.keys()) {
    const ext = path.extname(p).toLowerCase();
    if (!REPORT_EXT.has(ext)) continue;
    if (SECRET_NAME.test(path.basename(p)) || /[\\/]Claude Handoffs[\\/]/i.test(p)) {
      out.push({ path: p, note: "[not included: file name suggests credentials or it is itself a handoff]" });
      continue;
    }
    let st;
    try {
      st = fs.statSync(p);
    } catch {
      out.push({ path: p, note: "[file no longer exists]" });
      continue;
    }
    if (!st.isFile()) continue;
    if (st.size > 5 * 1024 * 1024) {
      out.push({ path: p, note: `[not included: ${formatSize(st.size)} is larger than the 5 MB report limit]` });
      continue;
    }
    const buf = fs.readFileSync(p);
    if (buf.includes(0)) {
      out.push({ path: p, note: "[not included: binary content]" });
      continue;
    }
    out.push({ path: p, content: buf.toString("utf8").replace(/^﻿/, "") });
  }
  return out;
}

// ---------------------------------------------------------------------------------------
// Secrets
// ---------------------------------------------------------------------------------------

const R = "[REDACTED]";

// Password-family key + separator + a quoted or bare value of any character class, so
// all-letter ("hunter") and all-digit ("482193") passwords are caught too. A bare value
// directly followed by "(" "[" or a word character is code (getPassword()), not a secret.
const PASSWORD_ASSIGN_RE = new RegExp(
  String.raw`((?<![A-Za-z0-9])[A-Za-z0-9_\-]*?(?:passw(?:or)?d|passphrase|passcode|pwd|[_-]pass(?![A-Za-z])|(?<![A-Za-z])pass[_-][A-Za-z0-9_\-]*|(?<![A-Za-z])pin(?![A-Za-z])|secret)[A-Za-z0-9_\-]*["']?)` +
    String.raw`(\s*(?::=|=>|:|=)\s*)` +
    String.raw`(?:(["'\x60])([^"'\x60\n]{3,200})\3|([^\s"'\x60,;(){}<>\[\]]{3,200})(?![(\[\w]))`,
  "gi"
);

const SECRET_PATTERNS = [
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, "[REDACTED PRIVATE KEY]"],
  [/\bsk-ant-[A-Za-z0-9_\-]{10,}/g, R],
  [/\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_\-]{20,}/g, R],
  [/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}/g, R],
  [/\bgithub_pat_[A-Za-z0-9_]{30,}/g, R],
  [/\bglpat-[A-Za-z0-9_\-]{20,}/g, R],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, R],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/g, R],
  [/\bAIza[0-9A-Za-z_\-]{35}\b/g, R],
  [/\b(?:sk|rk)_(?:live|test)_[0-9A-Za-z]{16,}/g, R],
  [/\bnpm_[A-Za-z0-9]{36}\b/g, R],
  [/\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, R],
  [/(\bBearer\s+)[A-Za-z0-9._~+\/=-]{16,}/gi, "$1" + R],
  // scheme://user:password@host
  [/(\b[a-z][a-z0-9+.-]*:\/\/[^\s:@\/]+:)[^\s@\/]{3,}(@)/gi, "$1" + R + "$2"],
  // KEY=value / "key": "value" where the key names a secret and the value looks like one
  [
    /((?:api[_-]?key|apikey|secret|token|passw(?:or)?d|pwd|access[_-]?key|private[_-]?key|client[_-]?secret|auth[_-]?key|credentials?)[A-Za-z0-9_\-]*["']?\s*[:=]\s*["']?)([^\s"'`,;(){}<>\[\]]{8,})/gi,
    (all, k, v) => (/[0-9]/.test(v) && /[A-Za-z]/.test(v) && !/^\$|^process\.env|^os\.environ|REDACTED/.test(v) ? k + R : all),
  ],
  // Passwords: any value, including all-letter or all-digit ones ("password: hunter", "pin=4821").
  [PASSWORD_ASSIGN_RE, (all, k, sep, q, qv, bare) => passwordValue(all, k + sep, q, qv, bare)],
  // Command-line password flags: --password hunter2, --password=hunter2, -Password "x", -pHunter (mysql).
  [/((?:^|\s)(?:--?(?:password|passwd|pass|pwd)|-Password)(?:=|\s+))(["']?)([^\s"']{3,})\2/gim, (all, k, q, v) => (isPlaceholder(v) ? all : `${k}${q}${R}${q}`)],
  [/(\bmysql(?:dump|admin)?\b[^\n]*?\s-p)([^\s-][^\s]{2,})/gi, "$1" + R],
];

const NOT_A_SECRET = /^(?:null|none|nil|true|false|undefined|string|str|number|int|integer|bool|boolean|object|any|optional|required|empty|hidden|masked|redacted|changeme|placeholder|secret|password|yes|no|on|off|env|process|self|this|new|function|lambda|type|text|hash|input|field|value)$/i;

function isPlaceholder(v) {
  return (
    NOT_A_SECRET.test(v) ||
    /REDACTED|^\*+$|^x+$|^\.+$|^<[^>]*>$|^\{\{.*\}\}$|^\$\{?[A-Za-z_]|^%[A-Za-z_]+%$|^process\.env|^os\.environ|^env[.:\[]/i.test(v)
  );
}

function passwordValue(all, keyPart, quote, quoted, bare) {
  // Keys that describe a password rather than hold one: password_policy, pin_length, ...
  const words = keyPart.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase().split(/[^a-z0-9]+/);
  if (words.some((w) => /^(count|len|length|size|max|min|policy|rule|rules|hint|prompt|label|field|name|file|path|url|type|enabled|required|reset|expiry|expires|expiration|manager|strength|id|hash|hashed)$/.test(w)))
    return all;
  const value = quote ? quoted : bare;
  const passwordKey = /passw|pwd|passphrase|passcode|(?:^|[_-])pass(?:$|[_\-"'])/i.test(keyPart.replace(/\s*(?::=|=>|:|=)\s*$/, ""));
  // A PIN is numeric; "pin: kept" (hash pinning) is not a secret.
  if (!passwordKey && words.includes("pin") && !/^\d{4,12}$/.test(value)) return all;
  // Digit-only values under "secret" keys are usually counters (secret_files=12).
  if (!passwordKey && !words.includes("pin") && /^\d+$/.test(value)) return all;
  if (quote) {
    if (isPlaceholder(quoted) || /\s{2,}/.test(quoted) || quoted.split(/\s+/).length > 3) return all;
    return keyPart + quote + R + quote;
  }
  // Bare values: skip code references (config.secret), placeholders and CONSTANT_NAMES.
  if (isPlaceholder(bare) || /\./.test(bare) || (/^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/.test(bare))) return all;
  return keyPart + R;
}

function redact(text) {
  for (const [re, rep] of SECRET_PATTERNS) text = text.replace(re, rep);
  return text;
}

// ---------------------------------------------------------------------------------------
// Paths and names
// ---------------------------------------------------------------------------------------

function desktopDir() {
  if (process.platform === "win32") {
    try {
      const out = execFileSync(
        "reg",
        ["query", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders", "/v", "Desktop"],
        { encoding: "utf8", windowsHide: true, timeout: 5000 }
      );
      const m = /Desktop\s+REG_(?:EXPAND_)?SZ\s+(.+)/i.exec(out);
      if (m) {
        const p = m[1].trim().replace(/%([^%]+)%/g, (s, v) => process.env[v] || s);
        if (fs.existsSync(p)) return p;
      }
    } catch {}
    for (const p of [path.join(os.homedir(), "Desktop"), path.join(os.homedir(), "OneDrive", "Desktop")]) {
      if (fs.existsSync(p)) return p;
    }
  }
  if (process.platform === "linux") {
    // XDG desktop folder (may be localized, e.g. ~/Schreibtisch).
    try {
      const out = execFileSync("xdg-user-dir", ["DESKTOP"], { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] }).trim();
      if (out && out !== os.homedir() && fs.existsSync(out)) return out;
    } catch {}
  }
  const p = path.join(os.homedir(), "Desktop");
  return fs.existsSync(p) ? p : os.homedir();
}

function projectName(cwd, entries) {
  let dir = cwd;
  if (!dir) for (const e of entries) if (e.cwd) { dir = e.cwd; break; }
  return path.basename(String(dir || "session").replace(/[\\/]+$/, "")) || "session";
}

function safeName(s) {
  return s.replace(/[<>:"/\\|?*\x00-\x1f]+/g, "_").replace(/\s+/g, "-").replace(/^[.\-_]+|[.\-_]+$/g, "").slice(0, 80) || "session";
}

function stamp(d) {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
}

function uniqueFile(dir, base) {
  let f = path.join(dir, base + ".txt");
  for (let n = 2; fs.existsSync(f); n++) f = path.join(dir, `${base}_${n}.txt`);
  return f;
}

function formatSize(bytes) {
  const units = ["bytes", "KB", "MB", "GB"];
  let v = bytes, u = 0;
  while (v >= 1024 && u < units.length - 1) { v /= 1024; u++; }
  return u === 0 ? `${bytes} bytes` : `${v.toFixed(1)} ${units[u]} (${bytes.toLocaleString("en-US")} bytes)`;
}

module.exports = { exportHandoff, detectMode, isGenuinePrompt, redact };

if (require.main === module) {
  try {
    main();
  } catch (err) {
    // Never let an unexpected error send a /handoff to the model; other prompts pass.
    if (handoffDetected) block(`/handoff failed: ${err && err.message}`);
  }
}
