#!/usr/bin/env node
// Large-session benchmark for the multimedia exports. Builds a synthetic transcript shaped like
// the largest session observed locally (about 402 MB, 836 image blocks, about 79 MB of
// distinct image data; most of the file is image data repeated in tool results, result
// records and request records), then runs each multimedia command through the hook and
// reports time, peak memory and output size against the 60 s hook limit.
//   node tests/media-bench.js            full size (~402 MB)
//   HANDOFF_BENCH_SCALE=0.25 node ...    smaller (CI)
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const I = require("./fixtures/images");

const SCALE = Number(process.env.HANDOFF_BENCH_SCALE || 1);
const ROOT = path.join(__dirname, "..");
const HANDOFF = path.join(ROOT, "src", "handoff.js");
const SESSION = "0f1e2d3c-4b5a-4968-8778-695a4b3c2d1e";
const base = fs.mkdtempSync(path.join(os.tmpdir(), "handoff-bench-"));
const proj = path.join(base, "proj"), out = path.join(base, "out"), tmp = path.join(base, "tmp");
for (const d of [proj, out, tmp, path.join(proj, ".git")]) fs.mkdirSync(d, { recursive: true });

const TARGET = Math.round(402 * 1048576 * SCALE);
const BLOCKS = Math.round(836 * SCALE);
const UNIQUE = Math.round(480 * SCALE); // distinct images, ~165 KB each => ~79 MB at scale 1
const images = [];
for (let i = 0; i < UNIQUE; i++) images.push(I.png(i % 3 ? 210 : 260, i % 3 ? 260 : 210, { noise: true, seed: i + 1 }).toString("base64"));
const imageSteps = (step) => step % 4 !== 3;
const tr = path.join(base, `${SESSION}.jsonl`);
const fd = fs.openSync(tr, "w");
let n = 0, written = 0, blocks = 0;
const ts = () => new Date(Date.UTC(2026, 2, 1, 9) + n++ * 1000).toISOString();
const put = (o) => { const s = JSON.stringify({ cwd: proj, sessionId: SESSION, timestamp: ts(), ...o }) + "\n"; fs.writeSync(fd, s); written += Buffer.byteLength(s); };
const img = (b64) => ({ type: "image", source: { type: "base64", media_type: "image/png", data: b64 } });
const lorem = "The build step reads the configuration, validates each entry and writes a summary. ";
let id = 0;
put({ type: "user", origin: { kind: "human" }, message: { role: "user", content: [{ type: "text", text: "Large synthetic task: build and verify the dashboard. 日本語 🙂" }, img(images[0])] } });
blocks++;
for (let step = 0; blocks < BLOCKS; step++) {
  const k = blocks % UNIQUE;
  const b64 = images[k];
  const kind = step % 4;
  if (kind === 0) {
    const t = `r${id++}`;
    put({ type: "assistant", message: { model: "m", content: [{ type: "tool_use", id: t, name: "Read", input: { file_path: path.join(proj, `shots/img${k}.png`) } }] } });
    put({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: t, content: [img(b64)] }] }, toolUseResult: { type: "image", file: { base64: b64, type: "image/png", originalSize: b64.length * 0.75, dimensions: { originalWidth: 210, originalHeight: 260, displayWidth: 210, displayHeight: 260 } } } });
  } else if (kind === 1 || kind === 2) {
    const t = `s${id++}`;
    put({ type: "assistant", message: { model: "m", content: [{ type: "tool_use", id: t, name: "mcp__Claude_Browser__computer", input: { action: "screenshot" } }] } });
    put({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: t, content: [img(b64)] }] } });
    if (kind === 2) {
      const c = `c${id++}`;
      put({ type: "assistant", message: { model: "m", content: [{ type: "tool_use", id: c, name: "mcp__Claude_Browser__computer", input: { action: "left_click", coordinate: [5, 5] } }] } });
      put({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: c, content: "clicked" }] } });
    }
  } else {
    const t = `b${id++}`;
    put({ type: "assistant", message: { model: "m", content: [{ type: "tool_use", id: t, name: "Bash", input: { command: "npm run build" } }] } });
    put({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: t, content: lorem.repeat(250) }] } });
    put({ type: "assistant", message: { model: "m", content: [{ type: "text", text: `Step ${step}: ${lorem.repeat(3)}` }] } });
    put({ type: "user", origin: { kind: "human" }, message: { role: "user", content: `Next step ${step}, please continue.` } });
  }
  if (imageSteps(step)) blocks++;
}
// Request records carry earlier image data again; handoff ignores them. They make up the
// rest of the file, as in the observed session.
for (let i = 0; written < TARGET; i++) put({ type: "api-request-blob", data: images[i % UNIQUE] + images[(i + 7) % UNIQUE] });
put({ type: "assistant", message: { model: "m", content: [{ type: "text", text: "Done: the dashboard builds and every page was checked." }] } });
fs.closeSync(fd);
console.log(`transcript: ${(fs.statSync(tr).size / 1048576).toFixed(0)} MB, ${blocks} image blocks, ${UNIQUE} distinct images (${(images.reduce((a, b) => a + b.length * 0.75, 0) / 1048576).toFixed(0)} MB)`);

const PEAK = path.join(base, "peak.js");
fs.writeFileSync(PEAK, `process.on("exit", () => require("fs").writeFileSync(process.env.HANDOFF_BENCH_PEAK, String(process.resourceUsage().maxRSS)));\n`);
const results = [];
let failed = 0;
for (const cmd of ["/handoff all html", "/handoff all pdf", "/handoff clean all html", "/handoff clean all pdf", "/handoff all", "/handoff html", "/handoff pdf"]) {
  const peakFile = path.join(base, "peak.txt");
  const t0 = Date.now();
  const r = spawnSync(process.execPath, ["--require", PEAK, HANDOFF], {
    input: JSON.stringify({ hook_event_name: "UserPromptSubmit", prompt: cmd, transcript_path: tr, cwd: proj, session_id: SESSION }),
    encoding: "utf8", timeout: 120000, maxBuffer: 1 << 24,
    env: { ...process.env, HANDOFF_OUT_DIR: out, TMP: tmp, TEMP: tmp, TMPDIR: tmp, HANDOFF_BENCH_PEAK: peakFile },
  });
  const ms = Date.now() - t0;
  let reason = "";
  try { reason = JSON.parse(r.stdout).reason; } catch { reason = (r.stderr || r.stdout || String(r.error)).slice(0, 400); }
  const peak = fs.existsSync(peakFile) ? Number(fs.readFileSync(peakFile, "utf8")) / 1024 : NaN;
  const lines = reason.split("\n");
  results.push({ cmd, seconds: (ms / 1000).toFixed(1), peakMB: Math.round(peak), output: lines[1] || "", images: lines.find((l) => l.startsWith("Images:")) || "", pdf: lines.find((l) => /PDF/.test(l)) || "" });
  console.log(`${cmd.padEnd(24)} ${(ms / 1000).toFixed(1).padStart(5)} s  peak ${String(Math.round(peak)).padStart(5)} MB  ${lines[1] || lines[0]}`);
  for (const l of lines.slice(2)) if (/Images:|PDF|Warning: the/.test(l)) console.log(" ".repeat(26) + l);
  if (ms > 60000) { failed++; console.log(" ".repeat(26) + "OVER THE 60 s HOOK LIMIT"); }
  if (r.status !== 0 || !/ \(\d[\d,]* bytes\)$/.test(lines[1] || "")) { failed++; console.log(" ".repeat(26) + "FAILED"); }
}
fs.writeFileSync(path.join(os.tmpdir(), "handoff-bench-results.json"), JSON.stringify({ scale: SCALE, transcriptMB: Math.round(fs.statSync(tr).size / 1048576), blocks, results }, null, 1));
try { fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch {}
if (failed) { console.log(`${failed} benchmark run(s) failed or exceeded the limit`); process.exit(1); }
