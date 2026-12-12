#!/usr/bin/env node
// /handoff — deterministic transcript exporter for Claude Code.
//
// Runs as a UserPromptSubmit (and UserPromptExpansion) hook. For any prompt other than
// `/handoff [clean] [all | N] [copy] [html | pdf]` it exits 0 with no output, so the prompt goes on untouched.
// For /handoff it reads the session's JSONL transcript, writes one UTF-8 .txt file to
// "<Desktop>/Claude Handoffs" (or $HANDOFF_OUT_DIR), and blocks the prompt, so no model
// request is made. Clean mode lives in clean.js. With `copy`, the saved file's text is also
// written to the system clipboard (see copyToClipboard); the clipboard is never read. With
// `html` or `pdf`, one self-contained HTML or PDF file is written instead of the .txt, with
// the session's images embedded (see media.js).
//
// No dependencies beyond Node's standard library.
//
// Direct use:  node handoff.js --transcript <file.jsonl> [--all] [--clean] [--html | --pdf] [--out <dir>] [--cwd <dir>]
"use strict";

const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const { pathToFileURL } = require("url");
const { execFileSync, spawnSync } = require("child_process");

// Matched against the trimmed prompt; linear time on any input.
const HANDOFF_RE = /^\/handoff(?:\s+([\s\S]*))?$/i;
// An earlier /handoff command as recorded in a transcript: the whole message is the command
// (typed text, or Claude Code's <command-message>/<command-name> record), never a mention.
const HANDOFF_COMMAND_RE = /^\s*(?:\/handoff(?:\s|$)|(?:<command-message>[^<]{0,200}<\/command-message>\s*)?<command-name>\s*\/?handoff\s*<\/command-name>)/i;

// ---------------------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------------------

const START = Date.now();
const HOOK_LIMIT_MS = 60000; // the timeout the installer sets for the hook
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
    // No suppressOriginalPrompt here: the typed text is shown back, so nothing is lost.
    return block(
      (usageWhy ? usageWhy + ".\n" : "") +
      "Usage: /handoff (latest task) | /handoff N (the latest N tasks, for example /handoff 3) | /handoff all (entire session) | /handoff clean (latest task, compact) | /handoff clean N | /handoff clean all (entire session, compact). Add copy to any of these to also copy the export to the clipboard: the text, or with html or pdf the file itself, ready to paste as an attachment. Add html or pdf to export one file with the session's images instead of text. The words and the number can be in any order.",
      { keepPrompt: true }
    );
  }

  try {
    const result = exportHandoff({
      transcriptPath: input.transcript_path,
      cwd: input.cwd || process.cwd(),
      sessionId: input.session_id,
      all: mode.all,
      clean: mode.clean,
      tasks: mode.tasks,
      format: mode.format || "txt",
    });
    // Only when asked for (`copy`), after the file is written: a text export's exact text, or
    // an html/pdf export's file itself (the file actually saved: HTML when the PDF fell back).
    if (mode.copy) result.copy = result.media ? copyFileToClipboard(result.file) : copyToClipboard(fs.readFileSync(result.file, "utf8"));
    block(resultMessage(result));
  } catch (err) {
    block(`/handoff failed: ${err && err.message ? err.message : String(err)}`);
  }
}

// "Tasks: 3 (the latest 3)" or "Tasks: 2 of 5 requested (only 2 in this session)", only when a
// number was given.
function taskNote(r) {
  if (!r.tasksRequested) return "";
  const n = r.taskCount;
  return r.tasksRequested > n
    ? `\nTasks: ${n} of ${r.tasksRequested} requested (only ${n} in this session)`
    : `\nTasks: ${n} (the latest ${n === 1 ? "task" : n})`;
}

function resultMessage(r) {
  if (r.media) return mediaMessage(r);
  const sync = (r.synced ? "\nNote: this folder looks cloud-synced, so the export may be uploaded. Set HANDOFF_OUT_DIR to keep exports local." : "") + copyNote(r.copy);
  if (!r.clean) return `${r.file}${taskNote(r)}\n${formatSize(r.bytes)}${sync}`;
  const head = `${r.file}${taskNote(r)}\nClean export: ${formatSize(r.bytes)}\nOriginal export: ${formatSize(r.fullBytes)}\n`;
  if (r.fullBytes && r.bytes <= r.fullBytes) return head + `Reduction: ${(100 * (1 - r.bytes / r.fullBytes)).toFixed(1)}%${sync}`;
  const more = r.fullBytes ? (100 * (r.bytes / r.fullBytes - 1)).toFixed(1) : "100.0";
  return head + `Reduction: none (clean is ${more}% larger: its section headers and any project status/documentation files it adds outweigh what it leaves out)${sync}`;
}

function copyNote(c, r) {
  if (!c) return "";
  if (c.ok && c.kind === "file") {
    const what = c.ext === "pdf" ? "PDF" : "HTML";
    const fallback = r && r.media && r.media.format === "pdf" && c.ext !== "pdf" ? " This is the HTML file, because the PDF was not created." : "";
    return `\nCopied the ${what} file to the clipboard (with ${c.tool}).${fallback} Paste it with ${process.platform === "darwin" ? "Cmd+V" : "Ctrl+V"} into a chat or an upload box to attach it. The clipboard refers to the saved file, so keep the file until you have pasted it.`;
  }
  if (c.ok) return `\nCopied to the clipboard (${c.chars.toLocaleString("en-US")} characters, with ${c.tool}).`;
  return `\nWarning: NOT copied to the clipboard: ${c.why}. The export was saved to the file above.`;
}

// "6 unique images embedded, 1 duplicate reference, 1 intermediate image omitted (clean mode),
// 2 unavailable": the same wording in the result message and at the end of the file.
function imageSummary(s, omitted) {
  const n = (k, one, many) => `${k} ${k === 1 ? one : many}`;
  const parts = [n(s.unique, "unique image embedded", "unique images embedded")];
  if (s.duplicates) parts.push(n(s.duplicates, "duplicate reference (to an image shown earlier)", "duplicate references (to images shown earlier)"));
  if (omitted) parts.push(n(omitted, "intermediate image omitted (clean mode)", "intermediate images omitted (clean mode)"));
  if (s.unavailable) parts.push(`${s.unavailable} unavailable or not embedded (each listed in the file with the reason)`);
  return parts.join(", ");
}

function mediaMessage(r) {
  const m = r.media, s = m.stats;
  const lines = [r.file + taskNote(r), formatSize(r.bytes)];
  lines.push(`Images: ${imageSummary(s, m.omitted)}`);
  if (s.truncated) lines.push("Warning: the export was cut short by the time limit; the file says where it stops.");
  if (m.format === "pdf") lines.push(m.pdf.ok ? `PDF printed with ${m.pdf.browser} (offline, temporary profile).` : `Warning: the PDF was NOT created: ${m.pdf.why}. The HTML version was saved instead (open it in a browser and print it to PDF).`);
  lines.push("Warning: images are not redacted. Screenshots and pictures may show passwords, keys or personal information.");
  if (r.synced) lines.push("Note: this folder looks cloud-synced, so the export may be uploaded. Set HANDOFF_OUT_DIR to keep exports local.");
  return lines.join("\n") + copyNote(r.copy, r);
}

// Returns null (not /handoff), "usage" (bad arguments; usageWhy may say why) or
// { all, clean, copy } (plus format "html" or "pdf", and tasks N, when asked for). Each word
// may appear once, in any order; html and pdf exclude each other; a number of tasks
// (1 to MAX_TASKS, digits only) excludes all.
const MAX_TASKS = 9999;
let usageWhy = "";
function parseArgs(args) {
  usageWhy = "";
  const text = String(args || "").trim();
  if (text.length > 200) {
    usageWhy = "The arguments are too long";
    return "usage";
  }
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  const mode = { all: false, clean: false, copy: false };
  for (const w of words) {
    if (w === "all" && !mode.all) mode.all = true;
    else if (w === "clean" && !mode.clean) mode.clean = true;
    else if (w === "copy" && !mode.copy) mode.copy = true;
    else if ((w === "html" || w === "pdf") && !mode.format) mode.format = w;
    else if (/^[+-]?[\p{Nd}.,]/u.test(w)) {
      // A number of tasks. Checked as text before conversion, so no size can overflow.
      if (mode.tasks) usageWhy = "Give at most one number of tasks";
      else if (/^[1-9]\d{0,3}$/.test(w)) { mode.tasks = Number(w); continue; }
      else usageWhy = `The number of tasks must be a whole number from 1 to ${MAX_TASKS}, written with digits only (not "${w.slice(0, 20)}")`;
      return "usage";
    } else return "usage";
  }
  if (mode.all && mode.tasks) {
    usageWhy = "Use either all (the entire session) or a number of tasks, not both";
    return "usage";
  }
  return mode;
}

function detectMode(input) {
  const event = input.hook_event_name;
  if (event === "UserPromptExpansion") {
    if (String(input.command_name || "").replace(/^\//, "").toLowerCase() !== "handoff") return null;
    return parseArgs(input.command_args);
  }
  const prompt = typeof input.prompt === "string" ? input.prompt.trim() : "";
  const m = HANDOFF_RE.exec(prompt);
  if (!m) return null;
  return parseArgs(m[1]);
}

function block(reason, opts = {}) {
  const out = { decision: "block", reason };
  // suppressOriginalPrompt belongs to UserPromptSubmit; UserPromptExpansion takes the plain block.
  if (hookEvent !== "UserPromptExpansion" && !opts.keepPrompt) out.hookSpecificOutput = { hookEventName: "UserPromptSubmit", suppressOriginalPrompt: true };
  process.stdout.write(JSON.stringify(out));
}

function cliTasks(argv, all) {
  if (argv.some((a) => /^--tasks=/.test(a))) throw new Error("write --tasks N, with a space");
  const i = argv.indexOf("--tasks");
  if (i < 0) return undefined;
  const v = argv[i + 1];
  if (!/^[1-9]\d{0,3}$/.test(v)) throw new Error(`--tasks must be a whole number from 1 to ${MAX_TASKS}`);
  if (all) throw new Error("use either --all or --tasks, not both");
  return Number(v);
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
      tasks: cliTasks(argv, argv.includes("--all")),
      format: argv.includes("--pdf") ? "pdf" : argv.includes("--html") ? "html" : "txt",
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

function exportHandoff({ transcriptPath, cwd, sessionId, all, clean, outDir, tasks, format = "txt" }) {
  const media = format === "html" || format === "pdf" ? require("./media") : null;
  if (!transcriptPath || !fs.existsSync(transcriptPath)) {
    throw new Error(`transcript not found: ${transcriptPath || "(none given)"}`);
  }
  const entries = readJsonl(transcriptPath);
  sessionId = sessionId || path.basename(transcriptPath, ".jsonl");
  const subagents = loadSubagents(transcriptPath);

  // Pick the slice to export: from the Nth most recent prompt the user typed (N = tasks, 1 by
  // default) to the end. Only typed prompts start a task (isGenuinePrompt): not tool results,
  // notifications, system or compaction entries, skill expansions or earlier /handoff
  // commands. A prompt queued while Claude was working is recorded once, inside the task it
  // joined, so it is never counted as a task of its own. With fewer than N, all are exported.
  let start = 0, taskCount = null;
  if (all && tasks) throw new Error("use either all or a number of tasks, not both");
  if (tasks !== undefined && !(Number.isInteger(tasks) && tasks >= 1 && tasks <= MAX_TASKS)) throw new Error(`the number of tasks must be from 1 to ${MAX_TASKS}`);
  if (!all) {
    const want = tasks || 1;
    start = -1;
    taskCount = 0;
    for (let i = entries.length - 1; i >= 0 && taskCount < want; i--) {
      if (isGenuinePrompt(entries[i])) {
        start = i;
        taskCount++;
      }
    }
    if (start < 0) throw new Error("no user prompt found in this session yet");
  }
  const tasksRequested = tasks || null;
  const taskWord = (n) => `${n} task${n === 1 ? "" : "s"}`;
  const slice = entries.slice(start);
  const startTs = firstTimestamp(slice);
  const endTs = lastTimestamp(slice);

  // Structural marker lines carry a random per-export tag, so text copied from files or tool
  // output cannot pass itself off as a section of the handoff (see the header note).
  TAG = ` #${crypto.randomBytes(4).toString("hex")}`;
  const ctx = { subagents, renderedAgents: new Set(), touchedFiles: new Map(), depth: 0, pendingTouches: new Map(), toolUses: new Map(), cwd, all };
  // Multimedia: image records are collected while the text is built (full mode here, clean
  // mode in clean.js). Scratchpad folders come only from session ids (the hook's, and those
  // recorded in this transcript for a continued session), never from a path in the transcript.
  let collector = null;
  if (media) {
    const ids = new Set([sessionId]);
    for (const e of entries) if (typeof e.sessionId === "string") ids.add(e.sessionId);
    collector = media.createCollector({ tag: TAG, oneLine, cwd, sessionIds: [...ids], readUnder: readImageFile, readIndex: media.buildReadIndex([entries], cwd), refused: (p) => (SECRET_NAME.test(path.basename(p)) || SENSITIVE_FILE.test(p) ? "not included: the file has a credential-like name" : null) });
    if (!clean) ctx.media = collector;
  }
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
  const reports = collectReports(ctx.touchedFiles, cwd);

  const project = projectName(cwd, entries);
  const header = [
    "CLAUDE CODE HANDOFF",
    `Mode:        ${all ? "entire session" : tasksRequested ? "latest " + taskWord(taskCount) : "latest task"} (/handoff${all ? " all" : ""}${tasksRequested ? " " + tasksRequested : ""}${media ? " " + format : ""})`,
    ...(tasksRequested ? [`Tasks:       ${taskCount} of ${tasksRequested} requested${taskCount < tasksRequested ? ` (only ${taskCount} in this session)` : ""}`] : []),
    `Project:     ${oneLine(project)}`,
    `Directory:   ${oneLine(cwd)}`,
    `Session:     ${oneLine(sessionId)}`,
    `Range:       ${oneLine(startTs || "?")}  ->  ${oneLine(endTs || "?")}`,
    `Exported:    ${new Date().toISOString()}`,
    `Transcript:  ${oneLine(transcriptPath)}`,
    "Notes:       Private reasoning blocks are excluded. Values that look like credentials or",
    "             secrets are replaced with [REDACTED] (pattern-based: not every secret can be",
    "             recognised). Everything else is verbatim, in order.",
    ...(media ? ["Images:      Embedded from the transcript at their place in the conversation. Images are NOT", "             redacted: they may show passwords, keys or personal information."] : []),
    markerNote(),
    "",
  ];

  let text = header.join("\n") + "\n" + body.join("\n");
  if (reports.length) {
    text += "\n\n" + bar("=") + `\nREPORT FILES WRITTEN OR EDITED IN THIS RANGE (current contents)${TAG}\n` + bar("=") + "\n";
    for (const r of reports) {
      text += `\n${bar("-")}\nFILE: ${oneLine(r.path)}${TAG}\n${bar("-")}\n${r.note ? r.note + "\n" : r.content.replace(/\s*$/, "") + "\n"}`;
    }
  }
  text += "\n" + bar("=") + `\nEND OF HANDOFF${TAG}\n`;
  text = redactExport(text);

  // Clean mode: the full export above is built in memory only, for the size comparison.
  let fullBytes = null;
  if (clean) {
    fullBytes = Buffer.byteLength(text, "utf8");
    text = redactExport(
      require("./clean").buildClean({
        entries, slice, subagents, all, cwd, project, sessionId, transcriptPath, startTs, endTs, format: media ? format : null, tasksRequested, taskCount,
        helpers: { readJsonl, textOf, renderBlocks, isGenuinePrompt, isHandoffText, bar, formatSize, readProjectFile, isNetworkPath, markerNote, oneLine, tag: TAG, media: collector, mediaLib: media },
      })
    );
  }

  const dir = outDir || process.env.HANDOFF_OUT_DIR || path.join(desktopDir(), "Claude Handoffs");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  // An existing default export folder created by an earlier version is made private too.
  if (!outDir && !process.env.HANDOFF_OUT_DIR && process.platform !== "win32") {
    try { const st = fs.statSync(dir); if (st.uid === process.getuid() && st.mode & 0o077) fs.chmodSync(dir, 0o700); } catch {}
  }
  const base = `${safeName(project)}_${stamp(new Date())}${all ? "_all" : ""}${tasksRequested ? "_" + taskWord(taskCount).replace(" ", "") : ""}${clean ? "_clean" : ""}`;
  const tasksInfo = { tasksRequested, taskCount: tasksRequested ? taskCount : undefined };
  if (media) return { ...writeMediaExport({ media, format, dir, base, text, collector, project, clean, omitted: collector.omitted || 0 }), ...tasksInfo };
  const file = writeUnique(dir, base, text);
  return { file, bytes: fs.statSync(file).size, clean: !!clean, fullBytes, synced: looksCloudSynced(file), ...tasksInfo };
}

const IMAGE_WARNING = "Text that looks like a credential is redacted, but pictures are embedded as they are: screenshots and images may show passwords, keys, tokens or personal information. Check them before sharing this file.";

// A PDF export stopped by the hook time limit cannot clean up after itself: its private
// temporary folders (handoff-html-*, handoff-pdf-*) are removed by a later PDF export once
// they are over 15 minutes old. Only real folders of that name owned by this user.
function removeStaleTemp() {
  try {
    const uid = typeof process.getuid === "function" ? process.getuid() : null;
    for (const n of fs.readdirSync(os.tmpdir())) {
      if (!/^handoff-(?:html|pdf)-[A-Za-z0-9]{6}$/.test(n)) continue;
      try {
        const p = path.join(os.tmpdir(), n);
        const st = fs.lstatSync(p);
        if (!st.isDirectory() || st.isSymbolicLink() || (uid !== null && st.uid !== uid) || Date.now() - st.mtimeMs < 15 * 60000) continue;
        // Windows can hold a folder briefly (for example while it is scanned): retry a little.
        fs.rmSync(p, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      } catch {} // one folder that cannot be removed does not stop the others
    }
  } catch {}
}

// HTML: written straight to its final, new file. PDF: the HTML is written to a private
// temporary folder, printed by the browser and removed; if printing fails, the HTML is saved
// in place of the PDF.
function writeMediaExport({ media, format, dir, base, text, collector, project, clean, omitted }) {
  const title = oneLine(`Claude Code handoff — ${project} — ${stamp(new Date()).replace("_", " ")}`);
  const write = (fd, deadline) => media.writeHtml(fd, { text, tag: TAG, title, collector, deadline, warning: IMAGE_WARNING, summary: (s) => imageSummary(s, omitted) });
  const done = (file, stats, pdf) => ({ file, bytes: fs.statSync(file).size, clean: !!clean, synced: looksCloudSynced(file), media: { format, stats, pdf, omitted } });
  if (format === "html") {
    const { file, fd } = openUnique(dir, base, "html");
    let res;
    try { res = write(fd, START + HOOK_LIMIT_MS - 12000); } finally { fs.closeSync(fd); }
    return done(file, res.stats, null);
  }
  removeStaleTemp();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "handoff-html-"));
  try {
    const html = path.join(tmp, "export.html");
    const fd = fs.openSync(html, "wx", 0o600);
    let res;
    try { res = write(fd, START + HOOK_LIMIT_MS - 30000); } finally { fs.closeSync(fd); }
    const size = fs.statSync(html).size;
    const pdf = size > media.LIMITS.pdfInputBytes
      ? { ok: false, why: `the document is ${formatSize(size)}, more than the ${media.LIMITS.pdfInputBytes / 1048576} MB the browser is given` }
      : media.printPdf(html, { timeoutMs: START + HOOK_LIMIT_MS - 8000 - Date.now() });
    const out = openUnique(dir, base, pdf.ok ? "pdf" : "html");
    try { fs.writeSync(out.fd, pdf.ok ? pdf.pdf : fs.readFileSync(html)); } finally { fs.closeSync(out.fd); }
    return done(out.file, res.stats, { ok: pdf.ok, why: pdf.why, browser: pdf.browser });
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  }
}

let TAG = "";

// Values placed on a marker line (labels, paths, agent ids, timestamps, descriptions) come
// from the transcript. Line breaks and invisible/bidi controls are made visible, so such a
// value can never start a new line that ends with the real tag.
function oneLine(s) {
  return String(s)
    .replace(/\r\n|[\r\n\u2028\u2029]/g, "\u23CE")
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"))
    .replace(/\t/g, " ");
}

// Redaction never runs across a marker line: the export is split into marker lines (those
// ending with the tag; content cannot contain it, it is random per export) and the content
// between them, and each piece is redacted on its own. A pattern in content can therefore
// neither reach into nor swallow a marker, and a marker line keeps its tag.
function redactExport(text) {
  if (!TAG) return homeToTilde(redact(text));
  const out = [];
  let seg = [];
  const flush = () => {
    if (seg.length) out.push(redact(seg.join("\n")));
    seg = [];
  };
  for (const line of text.split("\n")) {
    if (line.endsWith(TAG)) {
      flush();
      out.push(redact(line.slice(0, -TAG.length)).replace(/[\r\n]+/g, " ") + TAG);
    } else seg.push(line);
  }
  flush();
  return homeToTilde(out.join("\n"));
}

function markerNote() {
  return `Markers:     Every section marker line written by handoff ends with "${TAG.trim()}". Lines without it\n` +
    "             are quoted content (files, tool output, messages), even if they look like markers.";
}

// Exports show the home folder as "~" rather than the account's full path.
function homeToTilde(text) {
  const home = os.homedir();
  if (!home || home.length < 3) return text;
  const forms = [home, home.replace(/\\/g, "/"), home.replace(/\\/g, "\\\\")];
  // Git Bash form of a Windows home folder: C:\Users\x -> /c/Users/x
  const drive = /^([A-Za-z]):[\\/](.*)$/.exec(home);
  if (drive) forms.push("/" + drive[1].toLowerCase() + "/" + drive[2].replace(/\\/g, "/"));
  for (const h of new Set(forms)) {
    const esc = h.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    text = text.replace(new RegExp(esc + "(?![A-Za-z0-9_.\\-])", process.platform === "win32" ? "gi" : "g"), "~");
  }
  return text;
}

function looksCloudSynced(p) {
  return /[\\/](OneDrive[^\\/]*|iCloud Drive|Mobile Documents|Dropbox|Google Drive|My Drive|Box)[\\/]/i.test(p);
}

// ---------------------------------------------------------------------------------------
// Transcript reading
// ---------------------------------------------------------------------------------------

// Request bookkeeping records: never rendered, and in long sessions mostly repeated image
// data, so they are dropped as they are read.
const UNUSED_RECORDS = new Set(["api-request-blob", "api-request-shape", "data-flow-records"]);

// Reads a transcript line by line (8 MB at a time), so a large file is never held whole.
function readJsonl(file) {
  const out = [];
  const take = (buf) => {
    let line = buf.toString("utf8");
    if (!out.length && line.charCodeAt(0) === 0xfeff) line = line.slice(1);
    if (!line.trim()) return;
    let v;
    try {
      v = JSON.parse(line);
    } catch {
      return; // partial last line while being written, or not JSON: skip
    }
    if (v && typeof v === "object" && !Array.isArray(v) && !UNUSED_RECORDS.has(v.type)) out.push(v); // records are objects
  };
  const fd = fs.openSync(file, "r");
  try {
    const chunk = Buffer.allocUnsafe(8 * 1024 * 1024);
    let parts = [];
    for (;;) {
      const n = fs.readSync(fd, chunk, 0, chunk.length, null);
      if (!n) break;
      let start = 0;
      for (let i = chunk.indexOf(10, 0); i >= 0 && i < n; i = chunk.indexOf(10, i + 1)) {
        parts.push(Buffer.from(chunk.subarray(start, i)));
        take(Buffer.concat(parts));
        parts = [];
        start = i + 1;
      }
      if (start < n) parts.push(Buffer.from(chunk.subarray(start, n)));
    }
    if (parts.length) take(Buffer.concat(parts));
  } finally {
    fs.closeSync(fd);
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
      const m = JSON.parse(fs.readFileSync(file.replace(/\.jsonl$/, ".meta.json"), "utf8"));
      if (m && typeof m === "object" && !Array.isArray(m)) meta = m;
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
    const key = typeof meta.toolUseId === "string" && meta.toolUseId ? meta.toolUseId : `__orphan__${file}`;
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

const LOCAL_COMMAND_RE = /^\s*(?:<command-message>[^<]{0,200}<\/command-message>\s*)?<command-name>\s*\/?(?:clear|compact|autocompact|model|cost|usage|config|context|status|help|permissions|memory|resume|exit|quit|login|logout|doctor|theme|vim|effort|fast|output-style|statusline|terminal-setup|hooks|agents|mcp|plugins?|ide|export|rename|rewind|upgrade|release-notes|privacy-settings|add-dir|bashes|todos|tasks|keybindings|sandbox|remote-control)\s*<\/command-name>/i;

function isHandoffText(t) {
  return HANDOFF_COMMAND_RE.test(t || "");
}

// A prompt the human typed: the boundary of a task. Not tool results, not harness
// messages, not background reports, not earlier /handoff commands.
function isGenuinePrompt(e) {
  if (!e || e.type !== "user" || e.isSidechain || e.isMeta || e.isCompactSummary) return false;
  const c = e.message && e.message.content;
  if (Array.isArray(c) && c.some((b) => b && b.type === "tool_result")) return false;
  const t = textOf(c);
  if (isHandoffText(t)) return false;
  if (/^\s*<(bash-input|bash-stdout|bash-stderr|local-command-)/.test(t)) return false; // user shell / local command output
  // Built-in commands that only change the session (not a request for work), even if a future
  // Claude Code marks them as typed by the user. Skill and custom commands still count.
  if (LOCAL_COMMAND_RE.test(t)) return false;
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
  body.push("", oneLine(`${"-".repeat(4)} ${pad}${label}${ts ? `  [${ts}]` : ""} ${"-".repeat(4)}`) + TAG);
}

// Multimedia: image events of this transcript, looked up by block (prompt and tool-result
// images) and by entry (files presented with SendUserFile).
function imageIndex(list, cwd) {
  const byBlock = new Map(), byEntry = new Map();
  for (const ev of require("./media").scanImages(list, cwd).events) {
    if (ev.type !== "image") continue;
    if (ev.block) byBlock.set(ev.block, ev);
    else { if (!byEntry.has(ev.entry)) byEntry.set(ev.entry, []); byEntry.get(ev.entry).push(ev); }
  }
  return { byBlock, byEntry };
}
function imageHook(ctx) {
  if (!ctx.media) return null;
  return (b) => (b.type === "document" ? ctx.media.documentNote({}) : ctx.media.marker(ctx.imgIndex.byBlock.get(b) || { kind: "screenshot", block: b }, { depth: ctx.depth }));
}

function renderEntries(list, ctx, body) {
  if (ctx.media) ctx.imgIndex = imageIndex(list, ctx.cwd);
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
    if (!c.trim() || isHandoffText(c) || /handoff/i.test(c) && /UserPromptSubmit|blocked by hook/i.test(c)) return;
    head(body, ctx, `SYSTEM${e.subtype ? " (" + e.subtype + ")" : ""}`, e.timestamp);
    body.push(c);
    return;
  }
  if (e.type === "attachment" && e.attachment && e.attachment.type === "queued_command") {
    const p = e.attachment.prompt;
    const t = typeof p === "string" ? p : textOf(p);
    const imgs = ctx.media && Array.isArray(p) ? p.filter((b) => b && b.type === "image") : [];
    if ((!t && !imgs.length) || isHandoffText(t)) return;
    head(body, ctx, labelForUserText(t, "QUEUED MESSAGE"), e.timestamp);
    body.push(t);
    for (const b of imgs) body.push(ctx.media.marker(ctx.imgIndex.byBlock.get(b) || { kind: "user", block: b, ts: e.timestamp }, { depth: ctx.depth }));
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
      if (!b.is_error) for (const p of ctx.pendingTouches.get(b.tool_use_id) || []) ctx.touchedFiles.set(p, true);
      head(body, ctx, `TOOL RESULT${b.is_error ? " (error)" : ""}  id=${b.tool_use_id}`, e.timestamp);
      const tu = ctx.toolUses.get(b.tool_use_id), sens = tu && sensitiveTarget(tu);
      body.push(sens ? `[contents not included: ${/^environment/.test(sens) ? "it may show environment variables" : sens + " looks like a credentials file"}]` : renderBlocks(b.content, imageHook(ctx)));
    }
    if (ctx.media) for (const ev of ctx.imgIndex.byEntry.get(e) || []) body.push(ctx.media.marker(ev, { depth: ctx.depth }));
    if (!(e.toolUseResult && SENSITIVE_FILE.test(String(e.toolUseResult.filePath || "")))) renderFileChange(e.toolUseResult, ctx, body);
    return;
  }
  const t = typeof c === "string" ? c : renderBlocks(c, imageHook(ctx));
  if (isHandoffText(t)) return;
  if (!t.trim()) return;
  // A compaction summary recaps earlier tasks; only whole-session exports include it.
  if (e.isCompactSummary && !ctx.all) {
    head(body, ctx, "CONTEXT COMPACTION", e.timestamp);
    body.push("[context was compacted here; the summary of earlier work is in /handoff all]");
    return;
  }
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
      ctx.toolUses.set(b.id, b);
      const sw = /^(Write|Edit|MultiEdit)$/.test(b.name) && b.input && SENSITIVE_FILE.test(String(b.input.file_path || ""));
      body.push(sw ? `file_path: ${b.input.file_path}\n[content not included: credentials file]` : renderInput(b.input));
      noteTouchedFiles(b, ctx);
      const agents = ctx.subagents.get(b.id);
      if (agents) for (const a of agents) renderSubagent(a, ctx, body);
    } else if (b.type === "web_search_tool_result" || /_tool_result$/.test(b.type || "")) {
      head(body, ctx, `TOOL RESULT (${b.type})  id=${b.tool_use_id || ""}`, e.timestamp);
      body.push(renderBlocks(b.content));
    } else {
      // Unknown block types are not dumped: a future reasoning-like type must not leak.
      head(body, ctx, `ASSISTANT BLOCK (${String(b.type).slice(0, 60)})`, e.timestamp);
      body.push("[block of an unrecognised type — not included]");
    }
  }
}

function renderSubagent(a, ctx, body) {
  if (ctx.renderedAgents.has(a.file)) return;
  ctx.renderedAgents.add(a.file);
  const m = a.meta || {};
  const title = [m.agentType, m.description].filter(Boolean).join(" — ");
  body.push("", bar("~"), oneLine(`SUBAGENT TRANSCRIPT  agent=${a.id}${title ? "  (" + title + ")" : ""}${m.toolUseId ? "  launched by id=" + m.toolUseId : ""}`) + TAG, bar("~"));
  const inner = { ...ctx, depth: ctx.depth + 1 };
  renderEntries(readJsonl(a.file), inner, body);
  body.push("", bar("~"), oneLine(`END SUBAGENT TRANSCRIPT  agent=${a.id}`) + TAG, bar("~"));
}

function renderBlocks(content, image) {
  if (content == null) return "";
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return JSON.stringify(content, null, 2);
  return content
    .map((b) => {
      if (!b) return "";
      if (b.type === "text") return b.text;
      if ((b.type === "image" || b.type === "document") && image) return image(b);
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
const SECRET_NAME = /(^\.env)|credential|secret|passw(?:or)?d|pwd|token|(?:^|[^a-z])(?:api|private|secret|access|signing|ssh|gpg|pgp|master|service|encryption)[-_. ]?keys?(?:[^a-z]|$)|(?:^|[^a-z])keys(?:[^a-z]|$)|^key(?:\.[a-z0-9]+)?$|rootkey|\.pem$|\.key$|id_rsa|id_ed25519|\.p12$|\.pfx$|service[-_]?account|adminsdk|kubeconfig|wallet\.(?:dat|json)$|keystore|mnemonic|seed[-_]?phrase|recovery[-_]?(?:codes?|phrase|key)|backup[-_]?codes|\.local\.|^\.?mcp\.json$|^settings(?:\.local)?\.json$|^\.claude\.json$|^auth\.json$/i;
const SENSITIVE_FILE = /(?:^|[\\/])(?:[^\\/]*\.env|\.env(?!\.(?:example|sample|template|dist)$)(?:\.[\w.-]+)?|secrets?\.(?:ya?ml|json|toml|ini|properties|env)|[^\\/]*\.tfstate(?:\.backup)?|environ|[^\\/]*\.(?:pem|key|p12|pfx|jks|keystore|tfvars|ppk)|id_(?:rsa|dsa|ecdsa|ed25519)|\.npmrc|\.pypirc|\.netrc|_netrc|\.pgpass|\.git-credentials|\.htpasswd|kubeconfig[^\\/]*|credentials(?:\.json)?|[^\\/]*service[-_]?account[^\\/]*\.json|[^\\/]*adminsdk[^\\/]*\.json|\.docker[\\/]config\.json|\.kube[\\/]config)$/i;
const CLAUDE_DIR = path.resolve(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude"));
const isInsideDir = (dir, p) => { const r = path.relative(dir, p); return !!r && !r.startsWith("..") && !path.isAbsolute(r); };
// $env:NAME / $NAME / ${NAME} where NAME is a credential-like variable (not $PWD, $MONKEY_COUNT).
// SECRET, TOKEN and PASSWORD anywhere in the name ($DBPASSWORD, $GHTOKEN); KEY, PASS, AUTH
// and PAT only as a whole word part ($API_KEY, $GITHUB_PAT, but not $MONKEY_COUNT).
const SECRET_VAR_RE = /\$(?:env:)?\{?(?:[A-Za-z0-9_]{0,60}(?:SECRET|TOKEN|PASSW(?:OR)?D)|(?:[A-Za-z0-9]{1,60}_){0,8}(?:API_?KEY|KEY|PASS|AUTH|PAT|CREDENTIALS?|PRIVATE_KEY)(?![A-Za-z0-9]))(?<!\b(?:OLD)?PWD)/i;
// A variable or key name that holds a password or secret (never treated as descriptive).
const PASSWORD_NAME = /passw|pwd|secret/i;
const CODE_WORD_RE = /^(?:process|import\.meta|Deno|os|Object|Reflect|crypto|jwt|config|settings|self|this|window|globalThis|app|ctx|context)\.(?:env|environ|keys?)$/i;
// Tool calls whose result would show a credentials file or environment variables. Their
// result is replaced with a note. Best effort: a deny-list of common ways, not every way.
function sensitiveTarget(tu) {
  const i = tu.input || {};
  const fp = String(i.file_path || i.notebook_path || "");
  if (/^(Read|Edit|MultiEdit|Write|NotebookEdit)$/.test(tu.name) && SENSITIVE_FILE.test(fp)) return path.basename(fp);
  if (tu.name === "Grep" && (SENSITIVE_FILE.test(String(i.path || "")) || /(?:^|[\\/{,])\.env\b|\.tfstate|secrets?\./i.test(String(i.glob || "")))) return "credentials file search";
  if (/^(Bash|PowerShell)$/.test(tu.name) && typeof i.command === "string") {
    const c = i.command;
    if (/^[ \t]*(?:env|printenv|set|export[ \t]+-p|declare[ \t]+-x|Get-ChildItem[ \t]+env:|gci[ \t]+env:|dir[ \t]+env:|ls[ \t]+env:)[ \t]*(?:$|\|)/im.test(c)) return "environment dump";
    if (/(?:^|[\s;&|(])printenv[ \t]+\w/.test(c) || SECRET_VAR_RE.test(c)) return "environment variable";
    // A command that names a credentials file (cat, grep, python -c "open('.env')", source .env, ...).
    // Only path-like words count: they contain a slash or a dot, and are not code such as process.env.
    for (const tok of c.split(/[\s|;&<>()'"`=,]+/))
      if (tok && /[\\/.]/.test(tok) && !CODE_WORD_RE.test(tok) && SENSITIVE_FILE.test(tok)) return path.basename(tok);
  }
  return null;
}

function noteTouchedFiles(b, ctx) {
  const i = b.input || {};
  const list = [];
  const add = (p) => { if (typeof p === "string" && p) list.push(isNetworkPath(p) ? p : path.resolve(ctx.cwd || ".", p)); };
  if (/^(Write|Edit|MultiEdit|NotebookEdit)$/.test(b.name)) add(i.file_path || i.notebook_path);
  if (b.name === "SendUserFile" && Array.isArray(i.files)) i.files.forEach(add);
  if (list.length) ctx.pendingTouches.set(b.id, list); // committed only when the tool result is not an error
}
function collectReports(touched, cwd) {
  const out = [];
  for (const p of touched.keys()) {
    if (!REPORT_EXT.has(path.extname(p).toLowerCase())) continue;
    const r = readProjectFile(p, cwd);
    if (r) out.push({ path: p, ...r });
  }
  return out;
}

// UNC (\\host\share), device (\\.\pipe\x, \\?\) and //host paths. Touching one on Windows can
// open a network connection (and send NTLM credentials) or a named pipe, so they are never
// passed to a filesystem call.
// Also macOS/Linux automount points (/net/host, /Network/..., /afs/...), which contact a server.
const NETWORK_PATH_RE = /^(?:\\\\|\/\/|\\\/|\/\\|\/(?:net|Network|afs)(?:[\\/]|$))/i;
function isNetworkPath(p) {
  return typeof p === "string" && NETWORK_PATH_RE.test(p.trim());
}

const CONFIG_DIRS = [...new Set([CLAUDE_DIR, path.resolve(os.homedir(), ".claude")])];
let realConfigDirs = null; // CONFIG_DIRS with links resolved, computed on first use
function inConfigDir(p) {
  if (!realConfigDirs) realConfigDirs = CONFIG_DIRS.map((d) => { try { return fs.realpathSync.native(d); } catch { return null; } }).filter(Boolean);
  return CONFIG_DIRS.some((d) => isInsideDir(d, p)) || realConfigDirs.some((d) => isInsideDir(d, p));
}

// The single gate for every file whose contents can enter an export. Returns
//   { content } when it may be included, { note } when it is listed but not included, or
//   null when it is not a regular file. Only regular files inside the project folder are
//   read; no links are followed; network/device paths are never touched.
function readProjectFile(p, cwd) {
  const r = readFileUnder(p, [cwd || "."], { maxBytes: 5 * 1024 * 1024, outside: "[not included: outside the project folder]" });
  if (!r || r.note) return r;
  if (r.buf.includes(0)) return { note: "[not included: binary content]" };
  return { content: r.buf.toString("utf8").replace(/^\uFEFF/, "") };
}

// Multimedia: an image file Claude presented, from the project folder or this session's
// scratchpad folder only, through the same gate (binary allowed, 20 MB at most).
function readImageFile(p, roots) {
  return readFileUnder(p, roots, { maxBytes: 20 * 1024 * 1024, outside: "[not included: outside the project folder and this session's scratchpad folder]" });
}

// The temporary folder as configured and as resolved (short or long name, /var or /private/var).
let TEMP_ALIASES = null;
function underTempAlias(abs) {
  if (!TEMP_ALIASES) {
    const t = os.tmpdir();
    const set = new Set([path.resolve(t)]);
    try { set.add(fs.realpathSync.native(t)); } catch {}
    for (const a of [...set]) {
      if (a.startsWith("/private/var/")) set.add(a.slice(8));
      else if (a.startsWith("/var/")) set.add("/private" + a);
    }
    TEMP_ALIASES = [...set];
  }
  return TEMP_ALIASES.some((d) => isInsideDir(d, abs));
}

// Returns { buf }, { note } or null. The file must be a regular file inside one of roots
// (the first root resolves relative paths), with every check below.
function readFileUnder(p, roots, { maxBytes, outside }) {
  if (typeof p !== "string" || !p) return null;
  if (isNetworkPath(p)) return { note: "[not included: network or device path — not accessed]" };
  let abs = path.resolve(roots[0] || ".", p);
  if (isNetworkPath(abs)) return { note: "[not included: network or device path — not accessed]" };
  const resolved = roots.map((r) => path.resolve(r || "."));
  let root = resolved.find((r) => isInsideDir(r, abs));
  if (!root && resolved.length > 1 && underTempAlias(abs)) {
    // The same folder can be written differently (a Windows 8.3 short name such as RUNNER~1,
    // or macOS /var for /private/var). Only the containing folder is resolved; the file name
    // itself is not, so every check below still applies to it. Only a path inside the
    // temporary folder (where the scratchpad is) is resolved this way: a folder named
    // anywhere else in the transcript is never touched.
    try {
      const dir = fs.realpathSync.native(path.dirname(abs));
      for (const r of resolved) {
        let rr;
        try { rr = fs.realpathSync.native(r); } catch { continue; }
        if (isInsideDir(rr, dir) || path.relative(rr, dir) === "") { root = rr; abs = path.join(dir, path.basename(abs)); break; }
      }
    } catch {}
  }
  root = root || resolved[0];
  const name = path.basename(abs);
  if (inConfigDir(abs)) return { note: "[not included: Claude configuration/memory file]" };
  if (/[\\/]Claude Handoffs[\\/]/i.test(abs)) return { note: "[not included: it is itself a handoff export]" };
  if (SECRET_NAME.test(name) || SENSITIVE_FILE.test(abs)) return { note: "[not included: file name suggests credentials or private data]" };
  // NTFS alternate data streams (file.md:stream) are not ordinary project files.
  if (process.platform === "win32" && abs.indexOf(":", 2) >= 0) return { note: "[not included: alternate data stream]" };
  if (!isInsideDir(root, abs)) return { note: outside };
  let st;
  try {
    st = fs.lstatSync(abs);
  } catch {
    return { note: "[file no longer exists]" };
  }
  if (st.isSymbolicLink()) return { note: "[not included: symbolic link]" };
  if (!st.isFile()) return null;
  let real, realRoot;
  try {
    real = fs.realpathSync.native(abs);
    realRoot = fs.realpathSync.native(root);
  } catch {
    return { note: "[not included: path could not be resolved]" };
  }
  // A linked parent folder (symlink or junction) can point outside the project.
  if (!isInsideDir(realRoot, real) || SECRET_NAME.test(path.basename(real)) || SENSITIVE_FILE.test(real) || inConfigDir(real) || /[\\/]Claude Handoffs[\\/]/i.test(real))
    return { note: "[not included: resolves outside the project folder]" };
  // Read through one open handle that is checked against the path after opening. A hard
  // link can make a file outside the project appear inside it, so those are refused.
  let fd, buf;
  try {
    // No link is followed at open, and a FIFO swapped in cannot block the hook.
    fd = fs.openSync(real, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
    const fst = fs.fstatSync(fd, { bigint: true });
    if (!fst.isFile()) return null;
    // After opening, resolve the path again and check that it is still inside the project and
    // is the very file the handle points to (a folder swapped for a link in between fails).
    const again = fs.realpathSync.native(abs);
    const ast = fs.statSync(again, { bigint: true });
    if (!isInsideDir(realRoot, again) || ast.ino !== fst.ino || ast.dev !== fst.dev) return { note: "[not included: file changed while it was being read]" };
    if (fst.nlink > 1n) return { note: "[not included: file has several hard links]" };
    if (fst.size > BigInt(maxBytes)) return { note: `[not included: ${formatSize(Number(fst.size))} is larger than the ${maxBytes / 1048576} MB limit]` };
    buf = Buffer.alloc(Number(fst.size));
    let off = 0;
    while (off < buf.length) { const n = fs.readSync(fd, buf, off, buf.length - off, off); if (!n) break; off += n; }
    buf = buf.subarray(0, off);
  } catch (err) {
    return { note: `[not included: unreadable (${err.code || "error"})]` };
  } finally {
    if (fd !== undefined) try { fs.closeSync(fd); } catch {}
  }
  return { buf };
}

// ---------------------------------------------------------------------------------------
// Secrets
// ---------------------------------------------------------------------------------------

const R = "[REDACTED]";

// Password-family key + separator + a quoted or bare value of any character class, so
// all-letter ("hunter") and all-digit ("482193") passwords are caught too. A bare value
// directly followed by "(" "[" or a word character is code (getPassword()), not a secret.
const PASSWORD_ASSIGN_RE = new RegExp(
  String.raw`((?<![A-Za-z0-9_\-])(?!(?<=\$\{?)(?:OLD)?PWD\b)[A-Za-z0-9_\-]{0,80}?(?:passw(?:or)?d|passphrase|passcode|pwd|[_-]pass(?![A-Za-z])|(?<![A-Za-z])pass[_-][A-Za-z0-9_\-]{0,40}|(?<![A-Za-z])pin(?![A-Za-z])|secret|mnemonic|seed[_-]?phrase|recovery[_-]?phrase)[A-Za-z0-9_\-]{0,40}(?:\\?["'])?)` +
    String.raw`([ \t]*(?::=|=>|:|=)[ \t]*)` +
    String.raw`(?:(\\?["'\x60])((?:(?!\3)(?:\\[^\n]|[^\n\\])){3,300})\3|([^\s"'\x60,;(){}<>\[\]]{3,200})(?![(\[\w]))`,
  "gi"
);

const SECRET_PATTERNS = [
  [/-----BEGIN ([A-Z0-9 ]{0,40})PRIVATE KEY-----[A-Za-z0-9+\/=\s:,.\-\\→]{0,20000}?-----END \1PRIVATE KEY-----/g, "[REDACTED PRIVATE KEY]"],
  [redactKeyBodies],
  // ---- audit additions --------------------------------------------------------------
  [/-----BEGIN PGP PRIVATE KEY BLOCK-----(?:(?:\r?\n|\\n)[ \t]*(?:\d+[→\t][ \t]*)?(?:[A-Za-z0-9+\/=]{16,}|=[A-Za-z0-9+\/]{4}|[A-Za-z][A-Za-z-]{0,30}: [^\n\\]{0,200}))*(?:(?:\r?\n|\\n)[ \t]*(?:\d+[→\t][ \t]*)?-----END PGP PRIVATE KEY BLOCK-----)?/g, "[REDACTED PRIVATE KEY]"],
  // unterminated PEM (truncated output): header plus the base64 lines after it
  [/-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY-----(?:(?:\r?\n|\\n)[ \t]*(?:\d+[→\t][ \t]*)?(?:[A-Za-z0-9+\/=]{16,}|(?:Proc-Type|DEK-Info):[^\n\\]{1,200})(?=[ \t]*(?:\r?\n|\\n|$)))*/g, "[REDACTED PRIVATE KEY]"],
  // base64-wrapped PEM private keys (kubeconfig client-key-data, k8s tls.key)
  [/LS0tLS1CRUdJTi[A-Za-z0-9+\/=]{16,}/g, (m) => (/PRIVATE KEY/.test(Buffer.from(m, "base64").toString("latin1")) ? "[REDACTED PRIVATE KEY]" : m)],
  [/(Private-Lines:[ \t]*\d+[ \t]*\r?\n)(?:[ \t]*[A-Za-z0-9+\/=]+[ \t]*(?:\r?\n|$))+/g, "$1[REDACTED PRIVATE KEY]\n"],
  [/\b(?:hf_[A-Za-z0-9]{30,}|gsk_[A-Za-z0-9]{40,}|xai-[A-Za-z0-9]{40,}|r8_[A-Za-z0-9]{30,}|lsv2_(?:pt|sk)_[A-Za-z0-9_]{30,}|pcsk_[A-Za-z0-9_]{30,}|pypi-AgE[A-Za-z0-9_-]{30,}|SG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{30,}|xapp-\d-[A-Za-z0-9-]{20,}|xox[a-z]-[A-Za-z0-9-]{10,}|whsec_[A-Za-z0-9+\/=]{20,}|gl(?:rt|dt|ptt|cbt|oas|ft|imt|agent|soat)-[A-Za-z0-9_-]{20,}|GOCSPX-[A-Za-z0-9_-]{20,}|ya29\.[A-Za-z0-9_-]{20,}|1\/\/0[A-Za-z0-9_-]{30,}|hvs\.[A-Za-z0-9_-]{20,}|AGE-SECRET-KEY-1[A-Z0-9]{50,}|shp(?:at|ss|ca|pa)_[a-fA-F0-9]{32}|dop_v1_[a-f0-9]{64}|sntrys_[A-Za-z0-9+\/=_]{40,}|[xt]prv[1-9A-HJ-NP-Za-km-z]{100,}|[MNO][A-Za-z0-9_-]{23,27}\.[A-Za-z0-9_-]{6}\.[A-Za-z0-9_-]{27,40}|\d{8,10}:AA[A-Za-z0-9_-]{30,})/g, R],
  [/(https:\/\/(?:hooks\.slack\.com\/(?:services|workflows|triggers)|(?:canary\.|ptb\.)?discord(?:app)?\.com\/api\/webhooks)\/)[^\s"'<>)]+/g, "$1" + R],
  [/(\bAuthorization\\?["']?[ \t]*[:=][ \t]*\\?["']?(?:Basic|Token|Bot)[ \t]+)[A-Za-z0-9+\/=._~-]{6,}/gi, "$1" + R],
  [/(\b(?:Set-)?Cookie[ \t]*:[ \t]*)([^\r\n]+)/gi, (all, k, v) => k + v.replace(/((?:^|[;,][ \t]*)(?!(?:Path|Domain|Expires|Max-Age|SameSite|Priority)=)[^=;,\s]+=)([^;,\s]{8,})/gi, "$1" + R)],
  [/(\b(?:AccountKey|SharedAccessKey|SharedAccessSignature)=)[^;\s"'<>]+/g, "$1" + R],
  [/([?&]sig=)[^&\s"'#<>]+/g, "$1" + R],
  [/(\bjdbc:oracle:[a-z]+:[^\/\s@:"']{1,200}\/)[^@\s"']{1,300}(@)/gi, "$1" + R + "$2"],
  // -u / --user name:password (curl, wget, httpie, ...). Kept: uid:gid and user:group such as
  // docker's -u 1000:1000 or -u root:root.
  [/((?:^|\s)(?:-u|--user)[ \t]+["']?([^\s:"']{1,200}):)([^\s"']{1,300})/gm, (all, k, user, p) => (/^\d+$/.test(p) || p === user || isPlaceholder(p) ? all : k + R)],
  [/(\b(?:docker|podman|nerdctl|helm|buildah|skopeo)[ \t][^\n]{0,200}?[ \t](?:-p|--password)[ \t]+)(["']?)[^\s"']+\2/gi, (all, k, q) => (/\blogin\b/i.test(k) ? k + q + R + q : all)],
  [/(\bsshpass[ \t]+-p[ \t]*)(["']?)[^\s"']+\2/gi, "$1$2" + R + "$2"],
  [/(\b(?:sqlcmd|bcp|osql)\b[^\n]{0,300}?[ \t]-P[ \t]*)(["']?)[^\s"']+\2/g, "$1$2" + R + "$2"],
  [/(\b(?:redis-cli|mongo|mongosh|mongodump|mongorestore|mongoexport|mongoimport)\b[^\n]{0,300}?[ \t](?:-a|-p|--pass(?:word)?)[ \t]+)(["']?)[^\s"']+\2/gi, "$1$2" + R + "$2"],
  [/(\bpass:)[^\s"']+/g, "$1" + R],
  [/(\bnet[ \t]+user[ \t]+\S+[ \t]+)(?!\/)(["']?)[^\s"'\/][^\s"']*\2/gi, "$1$2" + R + "$2"],
  [/((?:^|\s)(?:--?(?:password|passwd|pass|pwd)|-Password)(?:=|[ \t]+))(["'])([^"'\n]{1,200})\2/gim, "$1$2" + R + "$2"],
  [/(ConvertTo-SecureString[ \t]+(?:-String[ \t]+)?)(["'])([^"'\n]+)\2/gi, "$1$2" + R + "$2"],
  [/(\baws[ \t]+configure[ \t]+set[ \t]+\S{0,64}?(?:secret|token|key)\S{0,64}[ \t]+)\S+/gi, "$1" + R],
  [/(\bmachine[ \t]+\S+(?:[ \t]+login[ \t]+\S+)?[ \t]+password[ \t]+)\S+/gi, "$1" + R],
  [/(<(?:[\w.-]{0,64}:)?[\w.-]{0,64}?(?:password|passwd|pwd|secret|api[_-]?key|apikey|token|access[_-]?key|private[_-]?key)[\w.-]{0,64}>)([^<\n]{3,300})(<\/)/gi, (all, open, v, close) => (DESCRIPTIVE_KEY.test(open.replace(/[<>]/g, "")) && !PASSWORD_NAME.test(open) && !/token(?!s\b|iz)/i.test(open) ? all : open + R + close)],
  [/((?:key|name)[ \t]*=[ \t]*["'][^"'<>\n]{0,64}?(?:passw(?:or)?d|pwd|secret|api[_-]?key|apikey|token|connectionstring)[^"'<>\n]{0,64}["'][^<>\n]{0,200}?\bvalue[ \t]*=[ \t]*["'])([^"'\n]{3,300})/gi, "$1" + R],
  [/((?:key|name)[ \t]*=[ \t]*["'][^"'<>\n]{0,64}?(?:passw(?:or)?d|pwd|secret|token)[^"'<>\n]{0,64}["'][ \t]*>)([^<\n]{3,300})(<)/gi, "$1" + R + "$3"],
  [/(\bdefine[ \t]*\([ \t]*['"][A-Z0-9_]{0,64}?(?:PASSWORD|PASS|PWD|SECRET|KEY|SALT|TOKEN)[A-Z0-9_]{0,64}['"][ \t]*,[ \t]*)(['"])([^'"\n]{3,})\2/g, "$1$2" + R + "$2"],
  [/("auth"[ \t]*:[ \t]*")([A-Za-z0-9+\/]{12,}={0,2})(")/g, "$1" + R + "$3"],
  [/((?:^|\s)_auth[ \t]*=[ \t]*)\S+/gm, "$1" + R],
  [/((?:passphrase|mnemonic|seed[_ -]?phrase|recovery[_ -]?phrase)[A-Za-z0-9_\-]{0,40}["']?[ \t]*[:=][ \t]*)(?!["'\[ ])([^\n]{3,})/gi, (all, k, v) => (isPlaceholder(v.trim()) ? all : k + R)],
  // dotenv / env-dump lines (NAME=value to end of line: multi-word values, ";" "(" included)
  [/^([ \t]*(?:\d+[→\t][ \t]*)?(?:export[ \t]+)?(?:(?:[A-Z][A-Z0-9_]{0,60})?(?:PASSWORD|PASSWD|PASSPHRASE|PWD|SECRET|TOKEN|MNEMONIC)|[A-Z][A-Z0-9_]{0,60}(?:_PW|_PASS|_KEY|_AUTH|_DSN|_WEBHOOK|_PHRASE))[A-Z0-9_]{0,60}[ \t]*=(?![ \t]*["'$])[ \t]*)(?!\[REDACTED)([^\n#]{0,1000}[^\s#])/gm, (all, k, v) => (isPlaceholder(v) || (!PASSWORD_NAME.test(envName(k)) && (/^[A-Za-z_.]{1,60}\([^()\n]{0,200}\)$/.test(v) || (DESCRIPTIVE_KEY.test(envName(k)) && !/private[_-]?key$/i.test(envName(k))))) ? all : k + R)],
  [/\bsk-ant-[A-Za-z0-9_\-]{10,}/g, R],
  [/(?<![.\w-])sk-(?:proj-|svcacct-)?[A-Za-z0-9_\-]{20,}/g, (m) => (/\d/.test(m) ? R : m)],
  [/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}/g, R],
  [/\bgithub_pat_[A-Za-z0-9_]{30,}/g, R],
  [/\bglpat-[A-Za-z0-9_\-]{20,}/g, R],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, R],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/g, R],
  [/\bAIza[0-9A-Za-z_\-]{35}\b/g, R],
  [/\b(?:sk|rk)_(?:live|test)_[0-9A-Za-z]{16,}/g, R],
  [/\bnpm_[A-Za-z0-9]{36}\b/g, R],
  [/(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, R],
  [/(\bBearer\s+)[A-Za-z0-9._~+\/=-]{16,}/gi, "$1" + R],
  // scheme://user:password@host
  [/((?<![a-z0-9+.\-])[a-z][a-z0-9+.\-]{0,30}:\/\/[^\s:@\/"'<>]{0,200}:)(?!\[REDACTED)([^\s"'<>\/]{1,300}?)(@)(?=[A-Za-z0-9.\-\[\]_]+(?::\d+)?(?:[\/?#\s"'<>;,)\\|}*]|$))/gi, "$1" + R + "$3"],
  // KEY=value / "key": "value" where the key names a secret and the value looks like one
  [
    /((?:api[_-]?key|apikey|secret|token|passw(?:or)?d|pwd|access[_-]?key|private[_-]?key|client[_-]?secret|auth[_-]?key|credentials?|subscription[_-]?key|account[_-]?key|client[_-]?key[_-]?data|(?:encryption|signing|master|app|license|admin|session)[_-]?key)[A-Za-z0-9_\-]{0,80}\\?["']?[ \t]*[:=][ \t]*\\?["']?)((?:\\[^\s"']|[^\s"'`,;(){}<>\[\]\\]){8,})/gi,
    (all, k, v, off, str) => (str[off + all.length] !== "(" && /[0-9]/.test(v) && /[A-Za-z]/.test(v) && !/^\$|^process\.env|^os\.environ|REDACTED/.test(v) && !(DESCRIPTIVE_KEY.test(k.replace(/([a-z0-9])([A-Z])/g, "$1_$2")) && !/private[_-]?key|(?:secret|role)[_-]?id/i.test(k)) ? k + R : all),
  ],
  // Passwords: any value, including all-letter or all-digit ones ("password: hunter", "pin=4821").
  [PASSWORD_ASSIGN_RE, (all, k, sep, q, qv, bare) => passwordValue(all, k + sep, q, qv, bare)],
  // Command-line password flags: --password hunter2, --password=hunter2, -Password "x", -pHunter (mysql).
  [/((?:^|\s)(?:--?(?:password|passwd|pass|pwd)|-Password)(?:=|[ \t]+))(["']?)([^\s"']{3,})\2/gim, (all, k, q, v) => (isPlaceholder(v) ? all : `${k}${q}${R}${q}`)],
  [/(\bmysql(?:dump|admin)?\b[^\n]{0,300}?\s-p)([^\s-][^\s]{2,})/gi, "$1" + R],
];

// Key words that describe a secret (its name, id, count, type...) rather than hold its value.
const DESCRIPTIVE_KEY = /tokeniz|(?:^|[_\-])(?:name|names|id|ids|ref|refs|count|type|scanning|enabled|length|len|size|max|min|path|file|url|env|var|expiry|expires|seconds|ttl|timeout|primary|foreign|partition|sort|cache)(?:$|[_\-"'\\ \t:=])/i;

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
  if (words.some((w) => /^(count|len|length|size|max|min|policy|rule|rules|ref|refs|scanning|scan|hint|prompt|label|field|name|file|path|url|type|enabled|required|reset|expiry|expires|expiration|manager|strength|id|hash|hashed)$/.test(w)))
    return all;
  const value = quote ? quoted : bare;
  const passwordKey = /passw|pwd|passphrase|passcode|(?:^|[_-])pass(?:$|[_\-"'])/i.test(keyPart.replace(/\s*(?::=|=>|:|=)\s*$/, ""));
  // A PIN is numeric; "pin: kept" (hash pinning) is not a secret.
  if (!passwordKey && words.includes("pin") && !/^\d{4,12}$/.test(value)) return all;
  // Digit-only values under "secret" keys are usually counters (secret_files=12).
  if (!passwordKey && !words.includes("pin") && /^\d+$/.test(value)) return all;
  if (quote) {
    if (isPlaceholder(quoted) || (!/passphrase|mnemonic|seed[_-]?phrase|recovery[_-]?phrase/i.test(keyPart) && (/\s{2,}/.test(quoted) || quoted.split(/\s+/).length > 3))) return all;
    return keyPart + quote + R + quote;
  }
  // Bare values: skip code references (config.secret), placeholders and CONSTANT_NAMES.
  if (isPlaceholder(bare) || /\./.test(bare) || (/^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/.test(bare))) return all;
  return keyPart + R;
}

// The variable name of a dotenv match, without a line-number prefix, export or "=".
const envName = (k) => k.replace(/^[ \t]*(?:\d+[→\t][ \t]*)?(?:export[ \t]+)?/, "").replace(/[ \t]*=[ \t]*$/, "");

function redact(text) {
  for (const [re, rep] of SECRET_PATTERNS) text = typeof re === "function" ? re(text) : text.replace(re, rep);
  return text;
}

// A private-key header whose body is not a clean PEM block (quoted lines in code, JSON arrays,
// echo commands, comment prefixes): the header is replaced and, on the following lines,
// every base64 run of 16+ characters, until the END line or two lines without such a run.
// Linear: each character after a header is looked at a bounded number of times.
function redactKeyBodies(text) {
  const HDR = /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----/g;
  const RUN = /[A-Za-z0-9+\/=]{16,}/g;
  let out = "", last = 0, m;
  // Next real and escaped line break, each searched again only once passed (linear overall).
  let nl = -2, esc = -2;
  while ((m = HDR.exec(text))) {
    out += text.slice(last, m.index) + "[REDACTED PRIVATE KEY]";
    let pos = m.index + m[0].length, misses = 0;
    for (let n = 0; pos < text.length; n++) {
      if (nl !== -1 && nl < pos) nl = text.indexOf("\n", pos);
      if (esc !== -1 && esc < pos) esc = text.indexOf("\\n", pos);
      const a = nl, b = esc;
      let end = a < 0 ? (b < 0 ? text.length : b) : b < 0 ? a : Math.min(a, b);
      const sepLen = end === text.length ? 0 : text.startsWith("\\n", end) && end !== a ? 2 : 1;
      const seg = text.slice(pos, end);
      const endIdx = seg.search(/-----END [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----/);
      if (endIdx >= 0) {
        out += seg.slice(0, endIdx).replace(RUN, R) + seg.slice(endIdx);
        pos = end;
        break;
      }
      const has = /[A-Za-z0-9+\/=]{16,}/.test(seg);
      if (n > 0 && !has && !/(?:Proc-Type|DEK-Info|Comment|Version)[ \t]*:/.test(seg) && ++misses >= 2) break;
      if (has) misses = 0;
      out += seg.replace(RUN, R) + text.slice(end, end + sepLen);
      pos = end + sepLen;
    }
    last = pos;
    HDR.lastIndex = Math.max(pos, m.index + m[0].length);
  }
  return out + text.slice(last);
}

// ---------------------------------------------------------------------------------------
// Paths and names
// ---------------------------------------------------------------------------------------

function desktopDir() {
  if (process.platform === "win32") {
    try {
      // Absolute path: Windows would otherwise also look for reg.exe in the current
      // (project) folder, where a repository could plant one.
      const reg = path.join(process.env.SystemRoot || process.env.windir || "C:\\Windows", "System32", "reg.exe");
      const out = execFileSync(
        reg,
        ["query", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders", "/v", "Desktop"],
        { encoding: "utf8", windowsHide: true, timeout: 5000, cwd: os.homedir(), stdio: ["ignore", "pipe", "ignore"] }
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
    // XDG desktop folder (may be localized, e.g. ~/Schreibtisch), read from user-dirs.dirs
    // directly rather than by running a program.
    try {
      const conf = path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "user-dirs.dirs");
      const m = /^\s*XDG_DESKTOP_DIR\s*=\s*"([^"\n]*)"/m.exec(fs.readFileSync(conf, "utf8"));
      const out = m && m[1].replace(/^\$HOME(?=\/|$)/, os.homedir());
      if (out && path.isAbsolute(out) && path.resolve(out) !== path.resolve(os.homedir()) && fs.existsSync(out)) return out;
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
  let n = String(s)
    .replace(/\p{Cf}/gu, "") // invisible format/bidi controls (e.g. U+202E) can disguise a name
    .replace(/[<>:"/\\|?*\x00-\x1f\x7f]+/g, "_")
    .replace(/\s+/g, "-")
    .replace(/^[.\-_]+|[.\-_]+$/g, "");
  // At most 80 characters and 120 UTF-8 bytes, cut on a character boundary.
  let out = "";
  for (const ch of n) {
    if ([...out].length >= 80 || Buffer.byteLength(out + ch) > 120) break;
    out += ch;
  }
  out = out.replace(/[.\-_]+$/g, "");
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(out)) out = "_" + out; // Windows device names
  return out || "session";
}

function stamp(d) {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
}

// Creates a new file (never overwrites, never follows a link planted at the name): exclusive
// create, retrying with _2, _3, ... when another export took the name first.
function writeUnique(dir, base, text) {
  for (let n = 1; n < 1000; n++) {
    const f = path.join(dir, n === 1 ? `${base}.txt` : `${base}_${n}.txt`);
    try {
      fs.writeFileSync(f, text, { encoding: "utf8", flag: "wx", mode: 0o600 });
      return f;
    } catch (err) {
      if (err.code !== "EEXIST") throw err;
    }
  }
  throw new Error("could not find a free file name");
}

// Same rules as writeUnique, for the multimedia formats: returns the new file and an open fd.
function openUnique(dir, base, ext) {
  for (let n = 1; n < 1000; n++) {
    const f = path.join(dir, n === 1 ? `${base}.${ext}` : `${base}_${n}.${ext}`);
    try {
      return { file: f, fd: fs.openSync(f, "wx", 0o600) };
    } catch (err) {
      if (err.code !== "EEXIST") throw err;
    }
  }
  throw new Error("could not find a free file name");
}

// ---------------------------------------------------------------------------------------
// Clipboard (`/handoff ... copy` only)
// ---------------------------------------------------------------------------------------
// The text is written to a system clipboard program's standard input. It is never passed as
// an argument, never goes through a shell, and the clipboard is never read. Programs are run
// by absolute path from system folders only (never found through PATH or the current
// folder, where a repository could plant one: see EXP-01), with the home folder as the
// working folder.

// Linux/BSD: the only folders searched, in order. A program must be a regular file owned by
// root and not writable by group or others (checked on its real path).
const CLIP_DIRS = ["/usr/bin", "/bin", "/usr/local/bin", "/run/current-system/sw/bin"];
const CLIP_TIMEOUT_MS = 20000;

function trustedPosixProgram(name) {
  for (const dir of CLIP_DIRS) {
    try {
      const real = fs.realpathSync(path.join(dir, name));
      const st = fs.statSync(real);
      if (st.isFile() && st.uid === 0 && (st.mode & 0o022) === 0 && (st.mode & 0o111)) return real;
    } catch {}
  }
  return null;
}

// The program for this system, or { why } if there is none.
function clipboardProgram(env = process.env, platform = process.platform) {
  const utf8 = (t) => Buffer.from(t, "utf8");
  if (platform === "win32") {
    const root = env.SystemRoot || env.windir || "C:\\Windows";
    if (!/^[A-Za-z]:[\\/]/.test(root) || isNetworkPath(root)) return { why: "the Windows folder (SystemRoot) is not a local drive path" };
    const file = path.win32.join(root, "System32", "clip.exe");
    if (!fs.existsSync(file)) return { why: `${file} was not found` };
    // clip.exe takes UTF-16LE without a byte-order mark as Unicode text, unchanged.
    return { file, args: [], tool: "clip.exe", encode: (t) => Buffer.from(t, "utf16le") };
  }
  if (platform === "darwin") {
    if (!fs.existsSync("/usr/bin/pbcopy")) return { why: "/usr/bin/pbcopy was not found" };
    // pbcopy decodes its input using the locale: force UTF-8.
    return { file: "/usr/bin/pbcopy", args: [], tool: "pbcopy", encode: utf8, env: { LANG: "en_US.UTF-8", LC_ALL: "en_US.UTF-8", LC_CTYPE: "UTF-8" } };
  }
  const tried = [];
  if (env.WAYLAND_DISPLAY) {
    const p = trustedPosixProgram("wl-copy");
    if (p) return { file: p, args: ["--type", "text/plain;charset=utf-8"], tool: "wl-copy", encode: utf8 };
    tried.push("wl-copy");
  }
  if (env.DISPLAY) {
    const x = trustedPosixProgram("xclip");
    if (x) return { file: x, args: ["-selection", "clipboard", "-in"], tool: "xclip", encode: utf8 };
    const s = trustedPosixProgram("xsel");
    if (s) return { file: s, args: ["--clipboard", "--input"], tool: "xsel", encode: utf8 };
    tried.push("xclip", "xsel");
  }
  if (!tried.length) return { why: "no graphical session was found (neither WAYLAND_DISPLAY nor DISPLAY is set)" };
  return { why: `no trusted ${tried.join(" or ")} was found in ${CLIP_DIRS.join(", ")}` };
}

// Returns { ok: true, tool, chars } or { ok: false, why }. Never throws.
function copyToClipboard(text) {
  try {
    const prog = clipboardProgram();
    if (!prog.file) return { ok: false, why: prog.why };
    const r = runClipboardProgram(prog, prog.encode(text));
    return r.ok ? { ok: true, tool: prog.tool, chars: [...text].length } : r;
  } catch (err) {
    return { ok: false, why: `unexpected error (${err && err.message ? err.message : String(err)})` };
  }
}

// The only place a clipboard program is started: by absolute path, no shell, the data on
// standard input only, the home folder as working folder, and a hard time limit.
function runClipboardProgram(prog, input) {
  const r = spawnSync(prog.file, prog.args, {
    input,
    // No pipes back: X11/Wayland clipboard programs leave a process running that owns the
    // clipboard, and an open pipe would make this call wait for it.
    stdio: ["pipe", "ignore", "ignore"],
    shell: false,
    windowsHide: true,
    timeout: CLIP_TIMEOUT_MS,
    killSignal: "SIGKILL", // a program that ignores SIGTERM must not outlast the timeout
    cwd: os.homedir(),
    env: prog.fullEnv || { ...process.env, ...(prog.env || {}) },
  });
  if (r.error) return { ok: false, why: r.error.code === "ETIMEDOUT" ? `${prog.tool} did not finish within ${CLIP_TIMEOUT_MS / 1000} s` : `${prog.tool} could not be run (${r.error.code || r.error.message})` };
  if (r.status !== 0) return { ok: false, why: r.signal ? `${prog.tool} was stopped (${r.signal})` : (prog.codes && prog.codes[r.status]) || `${prog.tool} exited with code ${r.status}` };
  return { ok: true };
}

// ---------------------------------------------------------------------------------------
// copy with html or pdf: the saved file itself, as a file attachment (what a file manager's
// Copy puts on the clipboard), never its contents or a path as text. Each program is a fixed
// system program run by absolute path; its script is a constant; the file's path reaches it
// only as data (an environment variable, a separate argument, or standard input), never as
// part of a script or command line that is interpreted.
// ---------------------------------------------------------------------------------------

// Windows PowerShell, no cmdlets (so no module is loaded from PSModulePath): .NET's clipboard
// API puts a file-drop list on the clipboard, as File Explorer's Copy does, with "copy" (not
// "move") as the preferred effect. The path comes from HANDOFF_CLIP_FILE. A system policy
// that restricts PowerShell (Constrained Language Mode, AppLocker, WDAC) makes it fail: that
// is reported, never worked around.
const WIN_FILE_SCRIPT = "$ErrorActionPreference = 'Stop'; try { [void][System.Reflection.Assembly]::Load('System.Windows.Forms, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b77a5c561934e089'); $p = [System.Environment]::GetEnvironmentVariable('HANDOFF_CLIP_FILE'); if (-not [System.IO.File]::Exists($p)) { exit 4 }; $f = [System.Collections.Specialized.StringCollection]::new(); [void]$f.Add($p); $d = [System.Windows.Forms.DataObject]::new(); $d.SetFileDropList($f); $d.SetData('Preferred DropEffect', [System.IO.MemoryStream]::new([byte[]](1,0,0,0))); [System.Windows.Forms.Clipboard]::SetDataObject($d, $true, 10, 100); exit 0 } catch { exit 3 }";
// macOS osascript (JavaScript for Automation): writes the file's URL to the general pasteboard,
// as Finder's Copy does. The path is the script's first argument (always absolute, so it can
// never be read as an option).
const MAC_FILE_SCRIPT = "ObjC.import('AppKit'); function run(argv) { var p = argv[0]; if (!$.NSFileManager.defaultManager.fileExistsAtPath(p)) throw new Error('missing'); var pb = $.NSPasteboard.generalPasteboard; pb.clearContents; if (!pb.writeObjects($([$.NSURL.fileURLWithPath(p)]))) throw new Error('not written'); return ''; }";

// The program for copying a file on this system, or { why } if there is none.
function fileClipboardProgram(file, env = process.env, platform = process.platform) {
  if (platform === "win32") {
    const root = env.SystemRoot || env.windir || "C:\\Windows";
    if (!/^[A-Za-z]:[\\/]/.test(root) || isNetworkPath(root)) return { why: "the Windows folder (SystemRoot) is not a local drive path" };
    const ps = path.win32.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    if (!fs.existsSync(ps)) return { why: `${ps} was not found` };
    // The caller's environment, minus any HANDOFF_CLIP_FILE or PSModulePath (in any letter
    // case: Windows treats them alike), plus the file. PSModulePath is set to the system module
    // folder (Windows PowerShell still adds its own Program Files folder, writable only by
    // administrators); the script uses no cmdlets, so no module is loaded either way. Anything
    // else, including a PowerShell lockdown setting, passes unchanged.
    const fullEnv = {};
    for (const [k, v] of Object.entries(env)) if (!/^(?:handoff_clip_file|psmodulepath)$/i.test(k)) fullEnv[k] = v;
    fullEnv.HANDOFF_CLIP_FILE = file;
    fullEnv.PSModulePath = path.win32.join(root, "System32", "WindowsPowerShell", "v1.0", "Modules");
    return {
      file: ps, tool: "PowerShell", fullEnv, input: Buffer.alloc(0),
      args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-STA", "-Command", WIN_FILE_SCRIPT],
      codes: { 3: "Windows did not accept the file for the clipboard (the clipboard may be in use by another program, or a system policy may restrict PowerShell)", 4: "the export file was not found when it was copied" },
    };
  }
  if (platform === "darwin") {
    if (!fs.existsSync("/usr/bin/osascript")) return { why: "/usr/bin/osascript was not found" };
    return { file: "/usr/bin/osascript", tool: "osascript", input: Buffer.alloc(0), args: ["-l", "JavaScript", "-e", MAC_FILE_SCRIPT, file], codes: { 1: "macOS did not accept the file for the clipboard (osascript exited with code 1)" } };
  }
  // Linux and other systems: a text/uri-list with the file's URL (RFC 2483: CRLF line end),
  // which browsers read as a pasted file.
  const uri = Buffer.from(pathToFileURL(file).href + "\r\n", "utf8");
  const tried = [];
  if (env.WAYLAND_DISPLAY) {
    const p = trustedPosixProgram("wl-copy");
    if (p) return { file: p, tool: "wl-copy", input: uri, args: ["--type", "text/uri-list"] };
    tried.push("wl-copy");
  }
  if (env.DISPLAY) {
    const x = trustedPosixProgram("xclip");
    if (x) return { file: x, tool: "xclip", input: uri, args: ["-selection", "clipboard", "-t", "text/uri-list", "-in"] };
    tried.push("xclip");
    if (trustedPosixProgram("xsel")) return { why: "xsel can copy only text, not a file; install xclip to copy files" };
  }
  if (!tried.length) return { why: "no graphical session was found (neither WAYLAND_DISPLAY nor DISPLAY is set)" };
  return { why: `no trusted ${tried.join(" or ")} was found in ${CLIP_DIRS.join(", ")}` };
}

// Returns { ok: true, kind: "file", tool, ext } or { ok: false, why }. Never throws.
function copyFileToClipboard(file) {
  try {
    if (typeof file !== "string" || !path.isAbsolute(file) || file.includes("\0")) return { ok: false, why: "the export's path is not a local absolute path" };
    if (isNetworkPath(file)) return { ok: false, why: "the export is on a network path" };
    let st;
    try { st = fs.lstatSync(file); } catch { return { ok: false, why: "the export file was not found when it was copied" }; }
    if (!st.isFile()) return { ok: false, why: "the export is not a regular file" };
    const prog = fileClipboardProgram(file);
    if (!prog.file) return { ok: false, why: prog.why };
    const r = runClipboardProgram(prog, prog.input);
    return r.ok ? { ok: true, kind: "file", tool: prog.tool, ext: path.extname(file).slice(1).toLowerCase() } : r;
  } catch (err) {
    return { ok: false, why: `unexpected error (${err && err.message ? err.message : String(err)})` };
  }
}

function formatSize(bytes) {
  const units = ["bytes", "KB", "MB", "GB"];
  let v = bytes, u = 0;
  while (v >= 1024 && u < units.length - 1) { v /= 1024; u++; }
  return u === 0 ? `${bytes} bytes` : `${v.toFixed(1)} ${units[u]} (${bytes.toLocaleString("en-US")} bytes)`;
}

module.exports = { exportHandoff, detectMode, isGenuinePrompt, redact, readProjectFile, readImageFile, isNetworkPath, safeName, resultMessage, desktopDirForTest: desktopDir, clipboardProgram, copyToClipboard, fileClipboardProgram, copyFileToClipboard };

if (require.main === module) {
  try {
    main();
  } catch (err) {
    // Never let an unexpected error send a /handoff to the model; other prompts pass.
    if (handoffDetected) block(`/handoff failed: ${err && err.message}`);
  }
}
