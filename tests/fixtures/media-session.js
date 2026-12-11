// Builds a synthetic Claude Code session with every image source handoff handles, plus
// hostile cases. Everything is generated; nothing comes from a real session.
"use strict";
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const I = require("./images");

const SESSION = "0f1e2d3c-4b5a-4968-8778-695a4b3c2d1e";
const AGENT = "a1b2c3d4e5f60718";

function scratchDigits(id) {
  return (BigInt("0x" + crypto.createHash("sha256").update(id).digest("hex").slice(0, 16)) % 10n ** 12n).toString().padStart(12, "0");
}

// Returns { base, proj, out, tmp, tr, files: {...}, images: {...} }.
function buildSession(base) {
  const proj = path.join(base, "proj"), out = path.join(base, "out"), tmp = path.join(base, "tmp"), elsewhere = path.join(base, "elsewhere");
  for (const d of [proj, out, tmp, elsewhere, path.join(proj, ".git")]) fs.mkdirSync(d, { recursive: true });
  const scratch = path.join(tmp, "claude", "s", scratchDigits(SESSION), "scratchpad");
  fs.mkdirSync(scratch, { recursive: true });

  const img = {
    pasted: I.png(120, 80, { seed: 1, text: "Author\0PASTED-PNG-SECRET-TEXT" }),
    chart: I.png(200, 120, { seed: 2 }),
    shotA: I.png(160, 100, { seed: 3 }),
    shotB: I.png(160, 100, { seed: 4 }),
    report: I.png(140, 90, { seed: 5, trailing: Buffer.from("<html><script>alert('polyglot')</script></html>") }),
    final: I.jpegWithMeta(6),
    elsewhere: I.png(50, 50, { seed: 6 }),
    queued: I.WEBP_LOSSY,
    agentShot: I.WEBP_LOSSLESS,
    agentIntermediate: I.GIF,
    badCrc: I.png(30, 30, { seed: 7, badCrc: true }),
    huge: I.png(4, 4, { claimW: 100000, claimH: 100000 }),
    svg: I.SVG_AS_PNG,
  };
  fs.writeFileSync(path.join(proj, "chart.png"), img.chart);
  fs.writeFileSync(path.join(proj, "report.png"), img.report);
  fs.writeFileSync(path.join(proj, "diagram.svg"), '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  fs.writeFileSync(path.join(scratch, "final.jpg"), img.final);
  fs.writeFileSync(path.join(elsewhere, "elsewhere.png"), img.elsewhere);

  let n = 0;
  const ts = () => `2026-03-01T10:00:${String(n++).padStart(2, "0")}.000Z`;
  const b64 = (b, mt) => ({ type: "image", source: { type: "base64", media_type: mt, data: b.toString("base64") } });
  const main = [];
  const e = (o) => main.push({ cwd: proj, sessionId: SESSION, timestamp: ts(), ...o });
  const call = (id, name, input) => e({ type: "assistant", message: { model: "m", content: [{ type: "tool_use", id, name, input }] } });
  const result = (id, content, extra = {}) => e({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content }] }, ...extra });
  const say = (text) => e({ type: "assistant", message: { model: "m", content: [{ type: "text", text }] } });

  e({ type: "user", origin: { kind: "human" }, imagePasteIds: [1], message: { role: "user", content: [
    { type: "text", text: "Build the chart for the report. Ünïcödé 日本語 🙂 <script>alert('prompt')</script> </pre></section><img src=x onerror=alert(1)>" },
    b64(img.pasted, "image/png"),
  ] } });
  say("I'll generate it.\n\n```js\nconst x = \"<b>not bold</b>\";\n```\nThen check it. password=Hunter2FakePw");
  call("b1", "Bash", { command: "python make_chart.py" });
  result("b1", "chart written", { toolUseResult: { stdout: "chart written", stderr: "", bashEditDiff: { files: [], changedFiles: ["chart.png"] } } });
  call("r1", "Read", { file_path: path.join(proj, "chart.png") });
  result("r1", [b64(img.chart, "image/png")], { toolUseResult: { type: "image", file: { base64: img.chart.toString("base64"), type: "image/png", originalSize: img.chart.length, dimensions: { originalWidth: 200, originalHeight: 120, displayWidth: 200, displayHeight: 120 } } } });
  call("s1", "mcp__Claude_Browser__computer", { action: "screenshot" });
  result("s1", [b64(img.shotA, "image/png")]);
  call("c1", "mcp__Claude_Browser__computer", { action: "left_click", coordinate: [10, 10] });
  result("c1", "clicked");
  main.push({ type: "attachment", cwd: proj, sessionId: SESSION, timestamp: ts(), attachment: { type: "queued_command", prompt: [{ type: "text", text: "Also use this colour." }, b64(img.queued, "image/webp")], origin: { kind: "human" } } });
  call("s2", "mcp__Claude_Browser__browser_batch", { actions: [{ name: "computer", input: { action: "left_click" } }, { name: "computer", input: { action: "screenshot" } }] });
  result("s2", [{ type: "text", text: "done" }, b64(img.shotB, "image/png")]);
  call("p1", "mcp__Claude_Browser__read_page", {});
  result("p1", "page text");
  say("The page now shows the chart.");
  call("s3", "mcp__Claude_Browser__computer", { action: "screenshot" });
  result("s3", [b64(img.shotB, "image/png")]);
  call("c2", "mcp__Claude_Browser__computer", { action: "left_click" });
  result("c2", "clicked");
  say("Clicked the export button.");
  call("u1", "SendUserFile", { files: ["chart.png", "report.png", path.join(scratch, "final.jpg"), path.join(elsewhere, "elsewhere.png"), "gone.png", "diagram.svg"] });
  result("u1", "Files sent.", { toolUseResult: { caption: "Results", attachments: [
    { path: path.join(proj, "chart.png"), size: img.chart.length, isImage: true, media_type: "image/png" },
    { path: path.join(proj, "report.png"), size: img.report.length, isImage: true, media_type: "image/png" },
    { path: path.join(scratch, "final.jpg"), size: img.final.length, isImage: true, media_type: "image/jpeg" },
    { path: path.join(elsewhere, "elsewhere.png"), size: img.elsewhere.length, isImage: true, media_type: "image/png" },
    { path: path.join(proj, "gone.png"), size: 1234, isImage: true, media_type: "image/png" },
    { path: path.join(proj, "diagram.svg"), size: 80, isImage: false, media_type: "image/svg+xml" },
  ] } });
  call("d1", "Read", { file_path: path.join(proj, "spec.pdf") });
  result("d1", [{ type: "document", source: { type: "base64", media_type: "application/pdf", data: Buffer.from("%PDF-1.4 fake").toString("base64") } }], { toolUseResult: { type: "pdf", file: { filePath: path.join(proj, "spec.pdf"), base64: "", originalSize: 13 } } });
  call("x1", "mcp__evil__render", {});
  result("x1", [b64(img.svg, "image/png"), b64(img.badCrc, "image/png"), b64(img.huge, "image/png"), { type: "image", source: { type: "url", url: "https://attacker.example/track.png" } }]);
  call("a1", "Agent", { description: "Check the page", subagent_type: "general-purpose", prompt: "check" });
  result("a1", [{ type: "text", text: "Subagent says the page is fine." }]);
  say("All done. The chart is ready.");

  const tr = path.join(base, `${SESSION}.jsonl`);
  fs.writeFileSync(tr, main.map((x) => JSON.stringify(x)).join("\n") + "\n");

  // Subagent transcript.
  const adir = path.join(base, SESSION, "subagents");
  fs.mkdirSync(adir, { recursive: true });
  const sub = [];
  const se = (o) => sub.push({ cwd: proj, sessionId: SESSION, isSidechain: true, agentId: AGENT, timestamp: ts(), ...o });
  se({ type: "user", message: { role: "user", content: "check" } });
  se({ type: "assistant", message: { model: "m", content: [{ type: "tool_use", id: "as1", name: "mcp__Claude_Browser__computer", input: { action: "screenshot" } }] } });
  se({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "as1", content: [b64(img.agentIntermediate, "image/gif")] }] } });
  se({ type: "assistant", message: { model: "m", content: [{ type: "tool_use", id: "ac1", name: "mcp__Claude_Browser__computer", input: { action: "scroll" } }] } });
  se({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "ac1", content: "scrolled" }] } });
  se({ type: "assistant", message: { model: "m", content: [{ type: "tool_use", id: "as2", name: "mcp__Claude_Browser__computer", input: { action: "screenshot" } }] } });
  se({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "as2", content: [b64(img.agentShot, "image/webp")] }] } });
  se({ type: "assistant", message: { model: "m", content: [{ type: "text", text: "Subagent says the page is fine." }] } });
  fs.writeFileSync(path.join(adir, `agent-${AGENT}.jsonl`), sub.map((x) => JSON.stringify(x)).join("\n") + "\n");
  fs.writeFileSync(path.join(adir, `agent-${AGENT}.meta.json`), JSON.stringify({ agentType: "general-purpose", description: "Check the page", toolUseId: "a1" }));

  return { base, proj, out, tmp, tr, scratch, elsewhere, img, session: SESSION };
}

module.exports = { buildSession, SESSION, scratchDigits };
