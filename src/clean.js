// /handoff clean — compact export for handing development context to another assistant.
//
// Deterministic: built only from the transcript, subagent transcripts/metadata and files on
// disk. Nothing is summarised or reworded; every included text is verbatim.
//
// Keeps:  user prompts, main assistant text, subagent final reports (deduplicated per agent
//         by exact content), subagent identity/model/effort/status, a file inventory, and the
//         current contents of report, status and documentation files.
// Drops:  raw tool calls/results (except ones that carry a final subagent report), source
//         code versions, terminal output, diffs, subagent investigative transcripts,
//         compaction summaries, harness bookkeeping and private reasoning.
// Images (html/pdf only): the ones media.selectClean picks — yours, those Claude presented,
//         final visual deliverables and the screenshots behind replies — at their place.
"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const DOC_EXT = new Set([".md", ".markdown", ".txt", ".rst", ".adoc"]);
// Project status/documentation files in the project root, included even when not edited.
// (Personal notes are only included when edited in the range; *.local.* files never are.)
const STATUS_DOC_RE = /^(readme|claude|agents|status|project[-_ ]?status|progress|roadmap|changelog|todo|decisions|handoff|plan)([-_. ][^\\/]*)?\.(md|markdown|txt|rst|adoc)$/i;
const AGENT_TOOLS = new Set(["Agent", "Task"]);
const PLACEHOLDER_RESULT = /report was delivered to you as a message|^\s*Async agent launched successfully/i;

function buildClean(o) {
  const H = o.helpers;
  const { slice, subagents, cwd } = o;

  // ---- subagent index ------------------------------------------------------------------
  const agentsById = new Map(); // id -> agent record
  for (const list of subagents.values()) for (const a of list) agentsById.set(a.id, a);
  const transcriptCache = new Map();
  const loadAgent = (a) => {
    if (!transcriptCache.has(a.file)) transcriptCache.set(a.file, H.readJsonl(a.file));
    return transcriptCache.get(a.file);
  };

  const info = new Map(); // agentId -> collected facts
  const agentInfo = (id) => {
    if (!info.has(id)) info.set(id, { id, launch: null, statuses: [], reports: [], record: agentsById.get(id) || null });
    return info.get(id);
  };

  // Launches in the main range, then recursively inside included subagent transcripts.
  const launches = new Map(); // toolUseId -> {input, ts, by}
  const scanLaunches = (list, by) => {
    for (const e of list) {
      if (e.type !== "assistant" || !Array.isArray(e.message && e.message.content)) continue;
      for (const b of e.message.content) {
        if (!b || b.type !== "tool_use") continue;
        if (!AGENT_TOOLS.has(b.name) && !subagents.has(b.id)) continue;
        launches.set(b.id, { input: b.input || {}, ts: e.timestamp, by, name: b.name });
        for (const a of subagents.get(b.id) || []) {
          const inf = agentInfo(a.id);
          if (!inf.launch) {
            inf.launch = launches.get(b.id);
            inf.launchId = b.id;
            scanLaunches(loadAgent(a), `agent ${a.id}`);
          }
        }
      }
    }
  };
  scanLaunches(slice, "main");

  // ---- reports and statuses from the main range ----------------------------------------
  const addReport = (id, source, ts, text) => {
    if (typeof text !== "string" || !text.trim()) return;
    agentInfo(id).reports.push({ source, ts, text });
  };
  const toolUseToAgent = (tuid) => {
    const list = subagents.get(tuid);
    return list && list.length === 1 ? list[0].id : null;
  };

  const handleText = (t, ts, origin, meta) => {
    // Messages from subagents / other sessions. Only entries the harness delivered (a peer or
    // task-notification origin, or a meta entry) are parsed: typed prompts and the user's own
    // shell output can contain the same tags.
    if (!fromHarness(origin, meta)) return;
    if (origin && origin.kind === "peer" && origin.from) {
      const body = typeof origin.handbackReportText === "string" && origin.handbackReportText.trim()
        ? origin.handbackReportText
        : (parseAgentMessages(t)[0] || {}).body;
      addReport(origin.from, origin.handback ? "agent message (hand-back)" : "agent message", ts, body);
    } else {
      for (const m of parseAgentMessages(t)) addReport(m.from, "agent message", ts, m.body);
    }
    // Task notifications: statuses, and results that are real reports.
    for (const n of parseTaskNotifications(t)) {
      const id = (n.taskId && agentsById.has(n.taskId) && n.taskId) || (n.toolUseId && toolUseToAgent(n.toolUseId)) || null;
      if (!id) continue;
      agentInfo(id).statuses.push({ status: n.status || "unknown", source: "task notification", ts, summary: n.summary });
      if (n.result && !PLACEHOLDER_RESULT.test(n.result)) addReport(id, "task notification result", ts, n.result);
    }
  };

  for (const e of slice) {
    if (e.type === "user") {
      const c = e.message && e.message.content;
      if (Array.isArray(c) && c.some((b) => b && b.type === "tool_result")) {
        for (const b of c) {
          if (b.type !== "tool_result" || !launches.has(b.tool_use_id)) continue;
          const id = toolUseToAgent(b.tool_use_id) || (e.toolUseResult && e.toolUseResult.agentId);
          if (!id) continue;
          const text = H.renderBlocks(b.content);
          const r = e.toolUseResult || {};
          if (r.status && r.status !== "async_launched") agentInfo(id).statuses.push({ status: r.status, source: "Agent tool result", ts: e.timestamp });
          else if (b.is_error) agentInfo(id).statuses.push({ status: "error", source: "Agent tool result", ts: e.timestamp });
          if (!PLACEHOLDER_RESULT.test(text)) addReport(id, "Agent tool result", e.timestamp, text);
        }
        continue;
      }
      handleText(typeof c === "string" ? c : H.textOf(c), e.timestamp, e.origin, e.isMeta);
    } else if (e.type === "attachment" && e.attachment && e.attachment.type === "queued_command") {
      const p = e.attachment.prompt;
      handleText(typeof p === "string" ? p : H.textOf(p), e.timestamp, e.attachment.origin, e.isMeta || e.attachment.isMeta === true || e.attachment.commandMode === "task-notification");
    }
  }

  // In whole-session mode, every recorded subagent belongs; in task mode, those launched in
  // the range or reporting in it (already in `info`).
  if (o.all) for (const id of agentsById.keys()) agentInfo(id);

  // SubagentHandback calls inside each subagent transcript are final reports.
  for (const inf of info.values()) {
    if (!inf.record) continue;
    const list = loadAgent(inf.record);
    for (const e of list) {
      if (e.type !== "assistant" || !Array.isArray(e.message && e.message.content)) continue;
      for (const b of e.message.content) {
        if (b && b.type === "tool_use" && b.name === "SubagentHandback") {
          const i = b.input || {};
          let text = typeof i.message === "string" ? i.message : typeof i.report === "string" ? i.report : null;
          if (text === null) try { text = JSON.stringify(i, null, 2); } catch { text = "[report could not be rendered]"; }
          addReport(inf.id, "SubagentHandback", e.timestamp, text);
        }
      }
    }
    inf.models = [...new Set(list.filter((e) => e.type === "assistant" && e.message && e.message.model).map((e) => e.message.model))];
    inf.startTs = H_first(list);
    inf.endTs = H_last(list);
    // No report delivered anywhere: the subagent's last assistant text is its final answer.
    if (!inf.reports.length) {
      for (let k = list.length - 1; k >= 0; k--) {
        const e = list[k];
        if (e.type !== "assistant") continue;
        const t = H.textOf(e.message && e.message.content);
        if (t.trim()) {
          addReport(inf.id, "final assistant message (no hand-back recorded)", e.timestamp, t);
          break;
        }
      }
    }
  }

  // ---- deduplicate reports per agent by exact content ----------------------------------
  const PRIORITY = ["SubagentHandback", "agent message (hand-back)", "agent message", "Agent tool result", "task notification result"];
  const rank = (s) => (PRIORITY.indexOf(s) < 0 ? 99 : PRIORITY.indexOf(s));
  const reportHashes = new Map(); // content hash -> "agent <id>"
  let duplicateCount = 0;
  for (const inf of info.values()) {
    const sorted = inf.reports
      .map((r, i) => ({ ...r, i }))
      .sort((a, b) => rank(a.source) - rank(b.source) || String(a.ts).localeCompare(String(b.ts)) || a.i - b.i);
    const unique = [];
    for (const r of sorted) {
      const key = norm(r.text);
      const hit = unique.find((u) => u.key === key);
      if (hit) {
        const exact = r.text.replace(/\r\n/g, "\n").trim() === hit.text.replace(/\r\n/g, "\n").trim();
        hit.alsoVia.push(`${r.source}${r.ts ? " @ " + r.ts : ""}${exact ? "" : " (same text apart from whitespace/harness escaping)"}`);
        duplicateCount++;
      } else unique.push({ ...r, key, alsoVia: [] });
    }
    inf.unique = unique.sort((a, b) => String(a.ts).localeCompare(String(b.ts)) || a.i - b.i);
    for (const u of unique) if (!reportHashes.has(hash(u.key))) reportHashes.set(hash(u.key), `agent ${inf.id}`);
  }

  const agents = [...info.values()].sort((a, b) =>
    String(a.startTs || (a.launch && a.launch.ts) || (a.unique[0] && a.unique[0].ts) || "").localeCompare(
      String(b.startTs || (b.launch && b.launch.ts) || (b.unique[0] && b.unique[0].ts) || "")
    )
  );
  const label = new Map(agents.map((a, i) => [a.id, `S${i + 1}`]));

  // ---- images (html/pdf) -----------------------------------------------------------------
  const M = H.media, ML = H.mediaLib;
  let mainImg = null;
  const agentImgs = new Map();
  if (M) {
    const scan = ML.scanImages(slice, cwd);
    const sel = ML.selectClean(scan);
    const byBlock = new Map(), byEntry = new Map();
    for (const ev of scan.events) {
      if (ev.type !== "image" || !sel.chosen.has(ev)) continue;
      if (ev.kind === "user" && ev.block) byBlock.set(ev.block, ev);
      else { if (!byEntry.has(ev.entry)) byEntry.set(ev.entry, []); byEntry.get(ev.entry).push(ev); }
    }
    let omitted = sel.omitted.screenshots + sel.omitted.viewed, agentShots = 0;
    for (const a of agents) {
      if (!a.record) continue;
      const as = ML.scanImages(loadAgent(a.record), cwd);
      const asel = ML.selectClean(as, { agent: true });
      const list = [];
      for (const ev of as.events) {
        if (ev.type !== "image" || !asel.chosen.has(ev)) continue;
        if (ev.kind === "screenshot" && ++agentShots > ML.LIMITS.cleanAgentScreenshots) { omitted++; continue; }
        list.push(ev);
      }
      omitted += asel.omitted.screenshots + asel.omitted.viewed;
      if (list.length) agentImgs.set(a.id, list);
    }
    M.omitted = omitted;
    mainImg = { byBlock, byEntry, hook: (b) => (b.type === "document" ? M.documentNote({}) : byBlock.has(b) ? M.marker(byBlock.get(b)) : `[image not included]`) };
  }

  // ---- conversation --------------------------------------------------------------------
  const conv = [];
  let prompts = 0, assistantMsgs = 0, compactions = 0;
  const T = H.tag || "";
  const one = H.oneLine || String;
  const add = (lab, ts, text) => conv.push("", one(`---- ${lab}${ts ? "  [" + ts + "]" : ""} ----`) + T, text);
  const mark = (ts, text) => conv.push(one(`  • ${text}${ts ? "  [" + ts + "]" : ""}`) + T);

  for (const e of slice) {
    if (e.type === "user") {
      const c = e.message && e.message.content;
      if (e.isCompactSummary) { compactions++; mark(e.timestamp, "[context was compacted here; summary omitted]"); continue; }
      if (Array.isArray(c) && c.some((b) => b && b.type === "tool_result")) {
        if (mainImg) for (const ev of mainImg.byEntry.get(e) || []) add("IMAGE", ev.ts, M.marker(ev));
        continue;
      }
      if (H.isGenuinePrompt(e)) {
        prompts++;
        conv.push("", H.bar("="));
        add("USER PROMPT", e.timestamp, typeof c === "string" ? c : H.renderBlocks(c, mainImg && mainImg.hook));
        continue;
      }
      const text = typeof c === "string" ? c : H.textOf(c);
      const shell = /^\s*<bash-(input|stdout|stderr)>/.exec(text || "");
      if (shell) { add(shell[1] === "input" ? "USER SHELL COMMAND" : "USER SHELL OUTPUT", e.timestamp, text); continue; }
      if (fromHarness(e.origin, e.isMeta)) markReports(text, e.timestamp, e.origin);
    } else if (e.type === "assistant") {
      const c = e.message && e.message.content;
      const blocks = typeof c === "string" ? [{ type: "text", text: c }] : Array.isArray(c) ? c : [];
      for (const b of blocks) {
        if (b && b.type === "text" && b.text && b.text.trim()) {
          assistantMsgs++;
          add("ASSISTANT", e.timestamp, b.text);
        } else if (b && b.type === "tool_use" && launches.has(b.id)) {
          const ids = (subagents.get(b.id) || []).map((a) => a.id);
          const i = b.input || {};
          const str = (x) => (typeof x === "string" ? x : "");
          const who = [str(i.name), str(i.subagent_type), str(i.description)].filter(Boolean).join(" — ") || str(b.name);
          const extra = [typeof i.model === "string" && `model ${i.model}`, typeof i.effort === "string" && `effort ${i.effort}`, i.run_in_background === true && "background"].filter(Boolean).join(", ");
          mark(e.timestamp, `[subagent launched: ${who}${extra ? " (" + extra + ")" : ""}${ids.length ? " → " + ids.map((x) => `${label.get(x)} agent ${x}`).join(", ") : ""}]`);
        }
      }
    } else if (e.type === "attachment" && e.attachment && e.attachment.type === "queued_command") {
      const p = e.attachment.prompt;
      const t = typeof p === "string" ? p : H.textOf(p);
      const qi = mainImg && Array.isArray(p) ? p.filter((b) => b && b.type === "image" && mainImg.byBlock.has(b)) : [];
      if ((!t && !qi.length) || H.isHandoffText(t)) continue;
      if (/<(agent-message|task-notification)\b/.test(t) && fromHarness(e.attachment.origin, e.isMeta || e.attachment.isMeta === true || e.attachment.commandMode === "task-notification")) markReports(t, e.timestamp, e.attachment.origin);
      else { add("QUEUED USER MESSAGE", e.timestamp, t); for (const b of qi) conv.push(M.marker(mainImg.byBlock.get(b))); }
    }
  }

  function markReports(t, ts, origin) {
    const froms = new Set();
    if (origin && origin.kind === "peer" && origin.from) froms.add(origin.from);
    for (const m of parseAgentMessages(t)) froms.add(m.from);
    for (const f of froms) mark(ts, `[report received from ${label.has(f) ? label.get(f) + " " : ""}agent ${f}; text in SUBAGENT REPORTS]`);
    for (const n of parseTaskNotifications(t)) {
      const id = (n.taskId && agentsById.has(n.taskId) && n.taskId) || (n.toolUseId && toolUseToAgent(n.toolUseId));
      mark(ts, `[task notification: ${n.summary || n.taskId || "task"} — ${n.status || "unknown"}${id ? " (" + label.get(id) + ")" : ""}]`);
    }
  }

  // ---- subagent section ----------------------------------------------------------------
  const sub = [];
  for (const a of agents) {
    const m = (a.record && a.record.meta) || {};
    const li = (a.launch && a.launch.input) || {};
    const statusParts = [];
    const seen = new Set();
    for (const s of a.statuses) {
      const k = `${s.status} (${s.source})`;
      if (!seen.has(k)) { seen.add(k); statusParts.push(k); }
    }
    if (a.unique.some((u) => u.source === "SubagentHandback")) statusParts.push("report delivered via SubagentHandback");
    if (m.finished === true) statusParts.push("finished (metadata)");
    if (m.finished === false) statusParts.push("not finished (metadata)");
    const fields = [
      ["Agent ID", a.id],
      ["Name", li.name || m.name],
      ["Type", m.agentType || li.subagent_type],
      ["Description", m.description || li.description],
      ["Requested model", li.model || m.model],
      ["Reasoning effort", li.effort || m.effort],
      ["Models used", (a.models || []).join(", ") || m.pickedEffortModel],
      ["Run mode", m.requestShape],
      ["Launched by", a.launch ? `${a.launch.by} (tool call ${a.launchId})` : undefined],
      ["Started", a.startTs || (a.launch && a.launch.ts)],
      ["Last activity", a.endTs],
      ["Status", statusParts.join("; ") || "no completion recorded"],
      ["Reports", `${a.unique.length} unique` + (a.unique.reduce((n, u) => n + u.alsoVia.length, 0) ? `, ${a.unique.reduce((n, u) => n + u.alsoVia.length, 0)} exact duplicate(s) omitted` : "")],
    ].filter(([, v]) => v !== undefined && v !== null && v !== "");
    sub.push("", H.bar("~"), one(`${label.get(a.id)}  SUBAGENT ${a.id}${fields.find((f) => f[0] === "Description") ? " — " + fields.find((f) => f[0] === "Description")[1] : ""}`) + T, H.bar("~"));
    for (const [k, v] of fields) sub.push(`${(k + ":").padEnd(18)}${v}`);
    a.unique.forEach((u, n) => {
      sub.push("", one(`---- ${label.get(a.id)} report ${n + 1} of ${a.unique.length} — ${u.source}${u.ts ? "  [" + u.ts + "]" : ""} ----`) + T);
      if (u.alsoVia.length) sub.push(`(identical copy also delivered via: ${u.alsoVia.join("; ")})`);
      sub.push(u.text.replace(/\s+$/, ""));
    });
    if (!a.unique.length) sub.push("", "(no report text recorded)");
    for (const ev of agentImgs.get(a.id) || []) sub.push("", one(`---- ${label.get(a.id)} IMAGE${ev.ts ? "  [" + ev.ts + "]" : ""} ----`) + T, M.marker(ev, { agent: label.get(a.id) }));
  }

  // ---- file inventory ------------------------------------------------------------------
  const inventory = fileInventory(slice, agents, loadAgent, cwd);

  // ---- report / status / documentation files -------------------------------------------
  const docs = [];
  const docHashes = new Map();
  const candidates = [];
  for (const f of inventory.files) if (DOC_EXT.has(path.extname(f.path).toLowerCase())) candidates.push({ p: f.path, why: f.status });
  // Root status/doc files are auto-included only in a project folder (a git repository root),
  // never in the home folder or an ordinary folder such as Documents.
  try {
    if (cwd && !H.isNetworkPath(cwd) && path.resolve(cwd).toLowerCase() !== path.resolve(require("os").homedir()).toLowerCase() && fs.existsSync(path.join(cwd, ".git")))
      for (const name of fs.readdirSync(cwd)) if (STATUS_DOC_RE.test(name)) candidates.push({ p: path.join(cwd, name), why: "project status / documentation" });
  } catch {}
  const done = new Set();
  for (const c of candidates) {
    const key = path.resolve(c.p).toLowerCase();
    if (done.has(key)) continue;
    done.add(key);
    const rel = relTo(cwd, c.p);
    // Same gate as the full export: regular files inside the project only, no links, no
    // network paths, no credential-like names, nothing from Claude's own config folder.
    const r = H.readProjectFile(c.p, cwd);
    if (!r) continue;
    if (r.note) { if (c.why !== "project status / documentation") docs.push({ rel, why: c.why, note: r.note }); continue; }
    const text = r.content;
    const h = hash(norm(text));
    if (reportHashes.has(h)) { docs.push({ rel, why: c.why, note: `[identical to a report of ${reportHashes.get(h)} — see SUBAGENT REPORTS]` }); continue; }
    if (docHashes.has(h)) { docs.push({ rel, why: c.why, note: `[identical to ${docHashes.get(h)} above]` }); continue; }
    docHashes.set(h, rel);
    docs.push({ rel, why: c.why, text });
  }

  // ---- assemble ------------------------------------------------------------------------
  const meta = sessionMeta(o.entries, slice);
  const reportsTotal = agents.reduce((n, a) => n + a.unique.length, 0);
  const out = [
    "CLAUDE CODE HANDOFF — CLEAN",
    `Mode:        ${o.all ? "entire session, clean" : o.tasksRequested ? `latest ${o.taskCount} task${o.taskCount === 1 ? "" : "s"}, clean` : "latest task, clean"} (/handoff clean${o.all ? " all" : ""}${o.tasksRequested ? " " + o.tasksRequested : ""}${o.format ? " " + o.format : ""})`,
    o.tasksRequested ? `Tasks:       ${o.taskCount} of ${o.tasksRequested} requested${o.taskCount < o.tasksRequested ? ` (only ${o.taskCount} in this session)` : ""}` : null,
    `Project:     ${(H.oneLine || String)(o.project)}`,
    `Directory:   ${(H.oneLine || String)(cwd)}`,
    `Session:     ${(H.oneLine || String)(o.sessionId + (meta.title ? "  (" + meta.title + ")" : ""))}`,
    `Range:       ${(H.oneLine || String)(o.startTs || "?")}  ->  ${(H.oneLine || String)(o.endTs || "?")}`,
    `Exported:    ${new Date().toISOString()}`,
    `Transcript:  ${(H.oneLine || String)(o.transcriptPath)}`,
    meta.models.length ? (H.oneLine || String)(`Models:      ${meta.models.join(", ")}`) : null,
    meta.versions.length ? (H.oneLine || String)(`Claude Code: ${meta.versions.join(", ")}${meta.entrypoint ? "  (" + meta.entrypoint + ")" : ""}`) : null,
    meta.branch ? (H.oneLine || String)(`Git branch:  ${meta.branch}`) : null,
    `Contents:    ${prompts} user prompt(s), ${assistantMsgs} assistant message(s), ${agents.length} subagent(s), ${reportsTotal} unique subagent report(s)` +
      (duplicateCount ? `, ${duplicateCount} duplicate report cop${duplicateCount === 1 ? "y" : "ies"} omitted` : "") +
      `, ${inventory.files.length} file(s) in inventory, ${docs.length} file(s) with contents` + (compactions ? `, ${compactions} compaction summar${compactions === 1 ? "y" : "ies"} omitted` : "") +
      (M ? `, ${M.records.length} image reference(s) (repeats of one image are embedded once), ${M.omitted} intermediate image(s) omitted` : ""),
    "Notes:       Verbatim, chronological text; nothing is summarised. Left out: tool calls and",
    "             results (except final subagent reports), code versions, tool terminal output, diffs,",
    "             subagent working transcripts, compaction summaries, harness bookkeeping and",
    "             private reasoning. Credential-like values are replaced with [REDACTED]",
    "             (pattern-based: not every secret can be recognised). Your own ! shell commands",
    "             and their output are kept.",
    ...(M ? ["Images:      Included: yours, those Claude presented, final visual deliverables and the", "             screenshots behind its replies. Images are NOT redacted: they may show passwords,", "             keys or personal information."] : []),
    H.markerNote ? H.markerNote() : null,
    "",
    H.bar("="),
    "CONVERSATION" + T,
    H.bar("="),
  ].filter((x) => x !== null);
  out.push(...conv);

  out.push("", "", H.bar("="), `SUBAGENT REPORTS (${agents.length} subagent(s), verbatim, exact duplicates removed)${T}`, H.bar("="));
  if (agents.length) out.push(...sub);
  else out.push("", "(no subagents in this range)");

  out.push("", "", H.bar("="), "FILE INVENTORY (from Write/Edit/NotebookEdit calls, literal delete commands and the disk at export time)" + T, H.bar("="));
  if (inventory.files.length) {
    for (const f of inventory.files) out.push(`${f.status.padEnd(26)}${relTo(cwd, f.path)}${f.detail ? "   (" + f.detail + ")" : ""}`);
  } else out.push("(no file changes recorded)");

  if (docs.length) {
    out.push("", "", H.bar("="), "REPORT, STATUS AND DOCUMENTATION FILES (current contents)" + T, H.bar("="));
    for (const d of docs) out.push("", H.bar("-"), (H.oneLine || String)(`FILE: ${d.rel}   [${d.why}]`) + T, H.bar("-"), d.note || d.text.replace(/\s+$/, ""));
  }
  out.push("", H.bar("="), "END OF HANDOFF" + T, "");
  return out.join("\n");

  function H_first(list) { for (const e of list) if (e.timestamp) return e.timestamp; return null; }
  function H_last(list) { for (let k = list.length - 1; k >= 0; k--) if (list[k].timestamp) return list[k].timestamp; return null; }
}

// ---------------------------------------------------------------------------------------
// Parsing helpers
// ---------------------------------------------------------------------------------------

// <agent-message from="id"> ... </agent-message>; the report follows the harness frame,
// every line indented by two spaces.
function parseAgentMessages(t) {
  // One message per entry, at the start of the text (optionally after Claude Code's
  // "Another Claude session sent a message:" line). Its report runs to the last closing tag,
  // so a report that quotes either tag is kept whole, and tags inside it are never parsed.
  if (!t) return [];
  const m = /^\s*(?:Another Claude session sent a message:\s*)?<agent-message from="([\w.:@-]{1,200})"[^>\n]{0,500}>/.exec(t.slice(0, 1200));
  if (!m) return [];
  const start = m.index + m[0].length;
  const close = t.lastIndexOf("</agent-message>");
  let body = t.slice(start, close >= start ? close : t.length);
  const k = body.indexOf("The report follows:");
  if (k >= 0) body = body.slice(body.indexOf("\n", k) + 1).replace(/^  /gm, "");
  return [{ from: m[1], body: body.replace(/^[ \t]*\n/, "").trimEnd() }];
}

function fromHarness(origin, meta) {
  return meta === true || !!(origin && origin.kind && origin.kind !== "human");
}

function parseTaskNotifications(t) {
  // One notification per entry, at the start of the text. Its fields are read only from the
  // part before <result>; the result (the subagent's own text, up to the last </result>) is
  // opaque, so tags quoted inside it cannot add or replace a notification.
  if (!t) return [];
  const s = t.trimStart();
  const OPEN = "<task-notification>", CLOSE = "</task-notification>";
  if (!s.startsWith(OPEN)) return [];
  const close = s.lastIndexOf(CLOSE);
  const inner = s.slice(OPEN.length, close > 0 ? close : s.length);
  const r = inner.indexOf("<result>");
  const header = r >= 0 ? inner.slice(0, r) : inner;
  const tag = (name) => {
    const a = header.indexOf(`<${name}>`);
    if (a < 0) return undefined;
    const b = header.indexOf(`</${name}>`, a);
    return b < 0 ? undefined : header.slice(a + name.length + 2, b).trim();
  };
  let result;
  if (r >= 0) {
    const e = inner.lastIndexOf("</result>");
    result = inner.slice(r + 8, e > r ? e : inner.length).trim();
  }
  return [{ taskId: tag("task-id"), toolUseId: tag("tool-use-id"), status: tag("status"), summary: tag("summary"), result }];
}

// Comparison key. Besides whitespace, it undoes the one fixed rewrite the harness applies to
// relayed reports: a leading "[harness: ...]" notice and control tags neutralised as "<\".
function norm(s) {
  return String(s)
    .replace(/^\s*\[harness:[^\]\n]*\]\s*/, "")
    .replace(/<\\/g, "<")
    .split(/\r?\n|\r/)
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
}
function hash(s) {
  return crypto.createHash("sha256").update(s).digest("hex");
}
function relTo(cwd, p) {
  const r = path.relative(cwd || "", p);
  return r && !r.startsWith("..") && !path.isAbsolute(r) ? r : p;
}

function sessionMeta(entries, slice) {
  const models = new Set(), versions = new Set();
  let entrypoint = null, branch = null, title = null;
  for (const e of slice) {
    if (e.type === "assistant" && e.message && e.message.model && e.message.model !== "<synthetic>") models.add(e.message.model);
    if (e.version) versions.add(e.version);
    if (e.entrypoint) entrypoint = e.entrypoint;
    if (e.gitBranch) branch = e.gitBranch;
  }
  for (const e of entries) if (e.type === "custom-title" && e.customTitle) title = e.customTitle;
  return { models: [...models], versions: [...versions], entrypoint, branch, title };
}

// ---------------------------------------------------------------------------------------
// File inventory
// ---------------------------------------------------------------------------------------

const DELETE_CMD_RE = [
  // One command line at a time ([ \t], never \s across lines), so parsing stays linear.
  /(?:^|[;&|][ \t]*|\n[ \t]*)rm[ \t]+((?:-[A-Za-z]+[ \t]+)*)((?:"[^"\n]+"|'[^'\n]+'|[^\s;&|]+)(?:[ \t]+(?:"[^"\n]+"|'[^'\n]+'|[^\s;&|-][^\s;&|]*))*)/g,
  /(?:^|[;|][ \t]*|\n[ \t]*)(?:Remove-Item|del|erase|ri)[ \t]+(?:-(?:LiteralPath|Path)[ \t]+)?("[^"\n]+"|'[^'\n]+'|[^\s;|]+)/gi,
];

function deleteTargets(cmd, cwd) {
  const out = [];
  if (typeof cmd !== "string") return out;
  for (const re of DELETE_CMD_RE) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(cmd))) {
      const args = (m[2] !== undefined ? m[2] : m[1]).match(/"[^"]+"|'[^']+'|\S+/g) || [];
      for (let a of args) {
        if (a.startsWith("-")) continue;
        a = a.replace(/^["']|["']$/g, "");
        // Not a literal path: globs, variables, ~ home expansion, subexpressions. A "~" inside
        // a path is fine (Windows 8.3 short names such as C:\PROGRA~1\).
        if (/[*?$`%]|^~|^\(|^@/.test(a)) continue;
        // Network/device paths (\\host\share, //host/x, \\.\pipe\x) are never looked up.
        if (NETWORK_PATH_RE.test(a)) continue;
        if (/^\/[a-z]\//i.test(a)) a = a[1] + ":" + a.slice(2); // Git Bash /e/x -> e:/x
        out.push({ p: path.resolve(cwd || ".", a), absolute: /^([a-z]:[\\/]|\\\\|\/)/i.test(a) });
      }
    }
  }
  return out;
}

// Same rule as handoff.js isNetworkPath (kept here so deleteTargets works on its own).
const NETWORK_PATH_RE = /^(?:\\\\|\/\/|\\\/|\/\\|\/(?:net|Network|afs)(?:[\\/]|$))/i;

function fileInventory(slice, agents, loadAgent, cwd) {
  const byPath = new Map();
  const isNet = (p) => NETWORK_PATH_RE.test(String(p).trim());
  const root = path.resolve(cwd || ".");
  const inProject = (p) => { const r = path.relative(root, p); return !!r && !r.startsWith("..") && !path.isAbsolute(r); };
  const touch = (p, ev, actor) => {
    if (typeof p !== "string" || !p) return;
    const key = isNet(p) ? p : path.resolve(cwd || ".", p);
    if (!byPath.has(key.toLowerCase())) byPath.set(key.toLowerCase(), { path: key, created: false, modified: 0, deleteCmd: false, actors: new Set() });
    const f = byPath.get(key.toLowerCase());
    if (ev === "create") f.created = true;
    else if (ev === "modify") f.modified++;
    else if (ev === "delete") f.deleteCmd = true;
    f.actors.add(actor);
  };
  const deletes = [];
  const scan = (list, actor) => {
    const results = new Map();
    for (const e of list) {
      if (e.type !== "user" || !Array.isArray(e.message && e.message.content)) continue;
      for (const b of e.message.content) if (b && b.type === "tool_result") results.set(b.tool_use_id, { err: !!b.is_error, r: e.toolUseResult });
    }
    for (const e of list) {
      if (e.type !== "assistant" || !Array.isArray(e.message && e.message.content)) continue;
      for (const b of e.message.content) {
        if (!b || b.type !== "tool_use") continue;
        const res = results.get(b.id);
        if (!res || res.err) continue; // failed or never completed
        const i = b.input || {};
        if (b.name === "Write" && i.file_path) touch(i.file_path, res.r && res.r.type === "create" ? "create" : "modify", actor);
        else if (/^(Edit|MultiEdit)$/.test(b.name) && i.file_path) touch(i.file_path, "modify", actor);
        else if (b.name === "NotebookEdit" && i.notebook_path) touch(i.notebook_path, "modify", actor);
        else if (/^(Bash|PowerShell)$/.test(b.name)) for (const d of deleteTargets(i.command, e.cwd || cwd)) deletes.push({ ...d, actor });
      }
    }
  };
  scan(slice, "main");
  for (const a of agents) if (a.record) scan(loadAgent(a.record), `agent ${a.id}`);
  // A delete command counts only for an absolute path, or a file this range already wrote:
  // a relative word in a command line cannot be placed reliably.
  for (const d of deletes) if (d.absolute || byPath.has(path.resolve(d.p).toLowerCase())) touch(d.p, "delete", d.actor);

  const files = [];
  for (const f of byPath.values()) {
    if (isNet(f.path)) { // never looked up on disk
      files.push({ path: f.path, status: "network path", detail: `not checked, by ${[...f.actors].join(", ")}` });
      continue;
    }
    if (f.deleteCmd && !f.created && !f.modified && !inProject(f.path)) { // a delete command naming a path elsewhere: never looked up
      files.push({ path: f.path, status: "delete command, outside project", detail: `not checked, by ${[...f.actors].join(", ")}` });
      continue;
    }
    const exists = fs.existsSync(f.path);
    let status;
    if (!exists && f.deleteCmd) status = f.created ? "created, then deleted" : "deleted";
    else if (!exists) {
      if (!f.created && !f.modified) continue; // delete command for something we cannot place
      status = "missing at export time";
    } else if (f.deleteCmd && !f.created && !f.modified) continue; // delete attempt; file still there
    else status = f.created ? "created" : "modified";
    const detail = [f.modified ? `${f.modified} edit${f.modified === 1 ? "" : "s"}` : null, `by ${[...f.actors].join(", ")}`].filter(Boolean).join(", ");
    files.push({ path: f.path, status, detail });
  }
  const order = { created: 0, "created, then deleted": 1, modified: 2, deleted: 3, "missing at export time": 4, "delete command, outside project": 5, "network path": 6 };
  files.sort((a, b) => order[a.status] - order[b.status] || a.path.localeCompare(b.path));
  return { files };
}

module.exports = { buildClean, parseAgentMessages, parseTaskNotifications, deleteTargets };
