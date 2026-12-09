// Local stand-in for the Anthropic Messages API, for testing /handoff without real inference.
// Every request is appended to the log file, so a test can count model requests exactly.
// Scripted conversation:
//   prompt containing STEP1 -> Write notes.txt -> "step one done"
//   prompt containing STEP2 -> (thinking) Read notes.txt -> Edit notes.txt -> Agent(SUBTASK)
//                              subagent: Read notes.txt -> final report text
//                              main: Write report.md -> final text that contains a fake secret (must be redacted)
// Usage: node mock-api.js <port> <logfile>
"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");

const port = Number(process.argv[2] || 8765);
const logFile = process.argv[3] || path.join(__dirname, "mock-requests.log");
let n = 0;

const FAKE_SECRET = "sk-ant-" + "api03-" + "Z9y8X7w6V5u4T3s2R1q0P9o8N7m6L5k4J3i2H1g0";

function textOf(c) {
  if (typeof c === "string") return c;
  return (c || []).map((b) => (b.type === "text" ? b.text : b.type === "tool_result" ? "[tool_result]" : "")).join("\n");
}

function decide(req) {
  // Claude Code may append "system"-role context after the last turn; script on the turns only.
  const msgs = (req.messages || []).filter((m) => m.role !== "system");
  const tools = (req.tools || []).map((t) => t.name);
  const agentTool = tools.includes("Agent") ? "Agent" : tools.includes("Task") ? "Task" : null;
  let fa = msgs.findIndex((m) => m.role === "assistant");
  if (fa < 0) fa = msgs.length;
  const firstUser = msgs.slice(0, fa).map((m) => textOf(m.content)).join("\n");
  const last = msgs[msgs.length - 1] || {};
  const lastHasResult = Array.isArray(last.content) && last.content.some((b) => b.type === "tool_result");
  const all = JSON.stringify(msgs);
  const isSub = all.includes("SUBTASK") && !all.includes("STEP2");
  const cwd = process.env.MOCK_CWD || process.cwd();

  if (!tools.length) return [{ type: "text", text: "ok" }];

  if (lastHasResult) {
    const prev = msgs[msgs.length - 2] || {};
    const tu = (Array.isArray(prev.content) ? prev.content : []).filter((b) => b.type === "tool_use").pop();
    const name = tu && tu.name;
    if (isSub) return [{ type: "text", text: "Subagent report: notes.txt has three lines and line two reads BETA (edited)." }];
    if (name === "Write" && /report\.md/.test(tu.input.file_path))
      return [{ type: "text", text: `All done. Final answer for step two.\nTest credential that must be hidden: ${FAKE_SECRET}\nAPI_KEY=abc123def456ghi789` }];
    if (name === "Write") return [{ type: "text", text: "step one done" }];
    if (name === "Read") return [{ type: "tool_use", name: "Edit", input: { file_path: path.join(cwd, "notes.txt"), old_string: "beta", new_string: "BETA (edited)" } }];
    if (name === "Edit" && agentTool)
      return [{ type: "tool_use", name: agentTool, input: { description: "Write review report", subagent_type: "general-purpose", prompt: "SUBTASK: write report.md summarising notes.txt" } }];
    if (name === agentTool)
      return [{ type: "tool_use", name: "Write", input: { file_path: path.join(cwd, "report.md"), content: "# Review report\n\nnotes.txt has three lines; line two was edited.\n" } }];
    return [{ type: "text", text: "ok" }];
  }

  // All user text since the last assistant turn (the prompt may sit beside reminder messages).
  let k = msgs.length - 1;
  while (k > 0 && msgs[k - 1].role !== "assistant") k--;
  const lastText = msgs.slice(k).map((m) => textOf(m.content)).join("\n");
  if (isSub && /SUBTASK/.test(lastText))
    return [{ type: "tool_use", name: "Read", input: { file_path: path.join(cwd, "notes.txt") } }];
  if (/STEP2/.test(lastText))
    return [
      { type: "thinking", thinking: "PRIVATE-REASONING-MARKER should never be exported", signature: "c2ln" },
      { type: "text", text: "I'll read the file first, then edit it and ask a subagent for a report." },
      { type: "tool_use", name: "Read", input: { file_path: path.join(cwd, "notes.txt") } },
    ];
  if (/STEP1/.test(lastText))
    return [{ type: "tool_use", name: "Write", input: { file_path: path.join(cwd, "notes.txt"), content: "alpha\nbeta\ngamma\n" } }];
  return [{ type: "text", text: "ok" }];
}

function sse(res, model, blocks) {
  const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`);
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  send("message_start", { message: { id: `msg_mock_${n}`, type: "message", role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } });
  blocks.forEach((b, index) => {
    if (b.type === "text") {
      send("content_block_start", { index, content_block: { type: "text", text: "" } });
      send("content_block_delta", { index, delta: { type: "text_delta", text: b.text } });
    } else if (b.type === "thinking") {
      send("content_block_start", { index, content_block: { type: "thinking", thinking: "", signature: "" } });
      send("content_block_delta", { index, delta: { type: "thinking_delta", thinking: b.thinking } });
      send("content_block_delta", { index, delta: { type: "signature_delta", signature: b.signature } });
    } else {
      send("content_block_start", { index, content_block: { type: "tool_use", id: `toolu_mock_${n}_${index}`, name: b.name, input: {} } });
      send("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: JSON.stringify(b.input) } });
    }
    send("content_block_stop", { index });
  });
  const stop = blocks.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn";
  send("message_delta", { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 5 } });
  send("message_stop", {});
  res.end();
}

http
  .createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      n++;
      fs.appendFileSync(logFile, `${new Date().toISOString()} ${req.method} ${req.url}\n`);
      if (req.method === "POST" && /\/v1\/messages\/count_tokens/.test(req.url)) {
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(JSON.stringify({ input_tokens: 10 }));
      }
      if (req.method === "POST" && /\/v1\/messages/.test(req.url)) {
        let j = {};
        try { j = JSON.parse(body); } catch {}
        if (process.env.MOCK_DUMP) fs.writeFileSync(process.env.MOCK_DUMP + "." + n + ".json", body);
        const blocks = decide(j);
        if (j.stream) return sse(res, j.model, blocks);
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(JSON.stringify({ id: `msg_mock_${n}`, type: "message", role: "assistant", model: j.model, content: blocks.map((b, i) => (b.type === "tool_use" ? { ...b, id: `toolu_mock_${n}_${i}` } : b)), stop_reason: blocks.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }));
      }
      res.writeHead(404, { "content-type": "application/json" });
      res.end("{}");
    });
  })
  .listen(port, "127.0.0.1", () => console.log(`mock API on http://127.0.0.1:${port}, log ${logFile}`));
