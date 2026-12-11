#!/usr/bin/env node
// Builds the sample exports in this folder from an entirely synthetic session (no real
// transcript, project or person). Images are rendered from small HTML mock-ups with the same
// isolated headless browser handoff uses for PDFs. Development only; not part of the package.
//   node examples/generate.js
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { spawnSync } = require("child_process");
const M = require("../src/media");

const browser = M.findBrowser();
if (!browser.file) { console.error(browser.why); process.exit(1); }
const OUT = __dirname;
const base = fs.mkdtempSync(path.join(os.tmpdir(), "handoff-samples-"));
const SESSION = "5a3c9e1b-7d24-4f60-9b8a-2c6e0f4d1a87";
const digits = (BigInt("0x" + crypto.createHash("sha256").update(SESSION).digest("hex").slice(0, 16)) % 10n ** 12n).toString().padStart(12, "0");
const home = path.join(base, "home");
const proj = path.join(home, "weather-dashboard");
const tmp = path.join(home, "AppData", "Local", "Temp");
const scratch = path.join(tmp, "claude", "s", digits, "scratchpad");
const trDir = path.join(home, ".claude", "projects", "weather-dashboard");
for (const d of [proj, path.join(proj, ".git"), path.join(proj, "docs"), scratch, trDir]) fs.mkdirSync(d, { recursive: true });

// ---- images ---------------------------------------------------------------------------
function shot(name, w, h, body) {
  const work = fs.mkdtempSync(path.join(base, "shot-"));
  const src = path.join(work, "page.html");
  fs.writeFileSync(src, `<!DOCTYPE html><meta charset="utf-8"><style>*{box-sizing:border-box}body{margin:0;font-family:"Segoe UI",system-ui,sans-serif}</style>${body}`);
  const out = path.join(work, "shot.png");
  const args = M.browserArgs(path.join(work, "profile"), "x", require("url").pathToFileURL(src).href)
    .filter((a) => !/^--(?:print-to-pdf|no-pdf-header-footer|print-to-pdf-no-header)/.test(a))
    .concat([`--screenshot=${out}`, `--window-size=${w},${h}`, "--hide-scrollbars", "--force-device-scale-factor=1"]);
  args.push(args.splice(args.indexOf(require("url").pathToFileURL(src).href), 1)[0]);
  spawnSync(browser.file, args, { stdio: "ignore", timeout: 60000, env: { ...process.env, TMP: work, TEMP: work, TMPDIR: work } });
  const buf = fs.readFileSync(out);
  fs.rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  console.log("image", name, buf.length);
  return buf;
}
const dash = (banner, temp, bars) => `
<div style="background:#0f172a;color:#fff;padding:14px 24px;font-size:20px;font-weight:600">☀ SkyCast — Weather Dashboard</div>
${banner}
<div style="display:flex;gap:20px;padding:20px 24px;background:#f1f5f9;height:100%">
 <div style="background:#fff;border-radius:10px;padding:20px;width:260px;box-shadow:0 1px 3px #0002">
  <div style="color:#64748b;font-size:14px">Current weather</div>
  <div style="font-size:22px;font-weight:600;margin-top:6px">Lisbon, Portugal</div>
  <div style="font-size:56px;font-weight:700;color:#0f172a">${temp}</div>
  <div style="font-size:16px">Sunny · Wind 12 km/h · Humidity 41%</div>
 </div>
 <div style="background:#fff;border-radius:10px;padding:20px;flex:1;box-shadow:0 1px 3px #0002">
  <div style="color:#64748b;font-size:14px;margin-bottom:10px">7-day forecast (°C)</div>
  <div style="display:flex;align-items:flex-end;gap:14px;height:170px">${bars}</div>
 </div>
</div>`;
const DAYS = [["Mon", 21], ["Tue", 22], ["Wed", 24], ["Thu", 27], ["Fri", 25], ["Sat", 20], ["Sun", 19]];
// Phone width: narrower bars and smaller labels, so all seven days fit (nothing overflows).
const mobileBars = DAYS.map(([d, t]) => `<div style="flex:1;min-width:0;text-align:center;font-size:10px"><div style="font-weight:600">${t}°</div><div style="height:${(t - 15) * 8}px;background:${t === 27 ? "#f97316" : "#3b82f6"};border-radius:3px 3px 0 0"></div><div>${d}</div></div>`).join("");
const barHtml = DAYS.map(([d, t]) => `<div style="flex:1;text-align:center;font-size:13px"><div style="font-weight:600">${t}°</div><div style="height:${(t - 15) * 12}px;background:${t === 27 ? "#f97316" : "#3b82f6"};border-radius:4px 4px 0 0"></div><div>${d}</div></div>`).join("");

const img = {
  wireframe: shot("wireframe", 640, 420, `<div style="background:#fffef5;height:420px;padding:18px;font-family:'Segoe Print','Comic Sans MS',cursive;color:#334155">
   <div style="border:3px dashed #475569;border-radius:6px;padding:8px;font-size:20px">HEADER — app name + logo</div>
   <div style="display:flex;gap:16px;margin-top:16px">
    <div style="border:3px dashed #475569;border-radius:6px;width:230px;height:230px;padding:10px;font-size:18px">Temperature card<br><br>city name<br>BIG number<br>conditions</div>
    <div style="border:3px dashed #475569;border-radius:6px;flex:1;height:230px;padding:10px;font-size:18px">7-day bar chart<br><br>▮ ▮ ▮ ▮ ▮ ▮ ▮<br><br>highlight the hottest day!</div>
   </div>
   <div style="margin-top:14px;font-size:16px;transform:rotate(-2deg)">→ dark header, light cards, rounded corners</div></div>`),
  error: shot("error", 900, 430, dash(`<div style="background:#dc2626;color:#fff;padding:10px 24px;font-weight:600">⚠ Error 429: API quota exceeded — showing cached data from 06:00</div>`, "—", DAYS.map(([d]) => `<div style="flex:1;text-align:center;color:#94a3b8">${d}<div style="height:40px;background:#e2e8f0"></div></div>`).join(""))),
  final: shot("final", 900, 400, dash("", "23 °C", barHtml)),
  mobile: shot("mobile", 375, 640, `<div style="width:375px;height:640px;overflow:hidden"><div style="background:#0f172a;color:#fff;padding:14px;font-size:18px;font-weight:600">☰ &nbsp;SkyCast</div>
   <div style="padding:14px;background:#f1f5f9;height:600px"><div style="background:#fff;border-radius:10px;padding:16px"><div style="color:#64748b">Current weather</div><div style="font-size:20px;font-weight:600">Lisbon, Portugal</div><div style="font-size:48px;font-weight:700">23 °C</div><div>Sunny</div></div>
   <div style="background:#fff;border-radius:10px;padding:16px;margin-top:12px"><div style="color:#64748b;margin-bottom:8px">7-day forecast</div><div style="display:flex;align-items:flex-end;gap:4px;height:130px;overflow:hidden">${mobileBars}</div></div></div></div>`),
  architecture: shot("architecture", 860, 300, `<div style="padding:30px;background:#fff;height:300px;font-size:16px">
   <div style="display:flex;align-items:center;gap:0">
   ${["Browser UI<br><small>React SPA</small>", "API Gateway<br><small>rate limit 60/min</small>", "Weather Service<br><small>Node.js</small>", "Cache<br><small>Redis · TTL 10 min</small>"].map((t, i) => `${i ? '<div style="width:46px;text-align:center;font-size:26px;color:#475569">→</div>' : ""}<div style="border:2px solid #2563eb;background:#eff6ff;border-radius:10px;padding:18px 10px;width:160px;text-align:center;font-weight:600">${t}</div>`).join("")}
   </div><div style="margin:30px 0 0 420px;border:2px dashed #16a34a;background:#f0fdf4;border-radius:10px;padding:14px;width:220px;text-align:center;font-weight:600">Open-Meteo API<br><small>external provider</small></div>
   <div style="position:absolute;left:520px;top:118px;font-size:26px;color:#16a34a">↓</div></div>`),
};
img.loading = shot("loading", 900, 400, dash("", "…", DAYS.map(([d]) => `<div style="flex:1;text-align:center;color:#94a3b8">${d}<div style="height:20px;background:#e2e8f0"></div></div>`).join("")).replace("Lisbon, Portugal", "Loading…"));
img.chart = shot("chart", 640, 360, `<div style="padding:20px;background:#fff;height:360px"><div style="font-size:18px;font-weight:600;margin-bottom:6px">Average July temperature by city (°C)</div>
  ${[["Lisbon", 28], ["Madrid", 33], ["Paris", 25], ["Oslo", 21], ["Tokyo 東京", 30], ["Cairo القاهرة", 35]].map(([c, t]) => `<div style="display:flex;align-items:center;margin:9px 0"><div style="width:130px">${c}</div><div style="height:26px;width:${t * 12}px;background:${t === 35 ? "#dc2626" : "#0ea5e9"};border-radius:3px"></div><div style="margin-left:8px;font-weight:600">${t}</div></div>`).join("")}</div>`);

fs.writeFileSync(path.join(proj, "docs", "forecast-chart.png"), img.chart);
fs.writeFileSync(path.join(scratch, "architecture.png"), img.architecture);

// ---- transcript ---------------------------------------------------------------------------
let n = 0;
const ts = () => new Date(Date.UTC(2026, 4, 12, 14, 0) + n++ * 37000).toISOString();
const b64 = (b) => ({ type: "image", source: { type: "base64", media_type: "image/png", data: b.toString("base64") } });
const main = [];
const e = (o) => main.push({ cwd: proj, sessionId: SESSION, timestamp: ts(), ...o });
const call = (id, name, input) => e({ type: "assistant", message: { model: "claude-sample", content: [{ type: "tool_use", id, name, input }] } });
const result = (id, content, extra = {}) => e({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content }] }, ...extra });
const say = (text) => e({ type: "assistant", message: { model: "claude-sample", content: [{ type: "text", text }] } });
const readImg = (id, file, buf, w, h) => { call(id, "Read", { file_path: file }); result(id, [b64(buf)], { toolUseResult: { type: "image", file: { base64: buf.toString("base64"), type: "image/png", originalSize: buf.length, dimensions: { originalWidth: w, originalHeight: h, displayWidth: w, displayHeight: h } } } }); };

e({ type: "user", origin: { kind: "human" }, imagePasteIds: [1], message: { role: "user", content: [
  { type: "text", text: "Build a small weather dashboard called SkyCast that follows my wireframe (attached). Show Lisbon by default.\nLabels must work in other languages too: 天気 (Japanese), الطقس (Arabic), Wetter (German) — and emoji 🌦️.\nUse this test key for now: WEATHER_API_KEY=sk-test-FAKE0123456789abcdef0123" },
  b64(img.wireframe),
] } });
say("I'll scaffold the dashboard to match the wireframe: a dark header, a temperature card on the left and a 7-day bar chart with the hottest day highlighted.\n\n```js\n// src/forecast.js\nexport function hottest(days) {\n  return days.reduce((a, b) => (b.temp > a.temp ? b : a));\n}\n```\n\nI'll keep the key out of the repository and read it from the environment instead.");
call("w1", "Write", { file_path: path.join(proj, "src", "forecast.js"), content: "export function hottest(days) { … }" });
result("w1", "File created successfully");
call("b1", "Bash", { command: "npm run dev" });
result("b1", "VITE v6 ready on http://localhost:5173");
call("s0", "mcp__Claude_Browser__computer", { action: "screenshot" });
result("s0", [b64(img.loading)]);
call("c0", "mcp__Claude_Browser__computer", { action: "left_click", coordinate: [120, 80] });
result("c0", "clicked");
call("s1", "mcp__Claude_Browser__computer", { action: "screenshot" });
result("s1", [b64(img.error)]);
say("The first load hit the provider's rate limit (Error 429). I'll add a 10-minute cache in front of the API so repeated loads don't spend quota.");
call("e1", "Edit", { file_path: path.join(proj, "src", "api.js"), old_string: "fetch(url)", new_string: "cached(url, 600)" });
result("e1", "The file has been updated.");
call("c1", "mcp__Claude_Browser__computer", { action: "key", text: "F5" });
result("c1", "pressed F5");
call("s2", "mcp__Claude_Browser__computer", { action: "screenshot" });
result("s2", [b64(img.final)]);
say("The dashboard now loads from the cache: Lisbon shows 23 °C and sunny, and the chart highlights Thursday (27 °C) as the hottest day.");
e({ type: "attachment", cwd: proj, sessionId: SESSION, timestamp: ts(), attachment: { type: "queued_command", prompt: "Can you also check it on a phone-sized screen, and give me a diagram of how the pieces fit together?", origin: { kind: "human" } } });
call("a1", "Agent", { description: "Check mobile layout", subagent_type: "general-purpose", prompt: "Open the dashboard at 375 px wide and report layout problems." });
result("a1", [{ type: "text", text: "Mobile check (375 px): the header collapses to a ☰ menu, the temperature card stacks above the chart, and nothing overflows horizontally. No problems found." }]);
call("b2", "Bash", { command: "node scripts/plot-july.js > docs/forecast-chart.png" });
result("b2", "wrote docs/forecast-chart.png", { toolUseResult: { stdout: "wrote docs/forecast-chart.png", stderr: "", bashEditDiff: { files: [], changedFiles: [path.join(proj, "docs", "forecast-chart.png")] } } });
readImg("r1", path.join(proj, "docs", "forecast-chart.png"), img.chart, 640, 360);
call("u1", "SendUserFile", { files: [path.join(scratch, "architecture.png"), path.join(proj, "docs", "forecast-chart.png")] });
result("u1", "Files sent.", { toolUseResult: { caption: "Architecture and July chart", attachments: [
  { path: path.join(scratch, "architecture.png"), size: img.architecture.length, isImage: true, media_type: "image/png" },
  { path: path.join(proj, "docs", "forecast-chart.png"), size: img.chart.length, isImage: true, media_type: "image/png" },
] } });
say("Done. Summary:\n\n- SkyCast shows Lisbon by default (23 °C, sunny) with a 7-day chart; Thursday is highlighted as the hottest day (27 °C).\n- API responses are cached for 10 minutes, which fixed the Error 429 rate-limit failure seen on first load.\n- The mobile layout was checked at 375 px: no problems.\n- I sent you an architecture diagram (Browser UI → API Gateway → Weather Service → Redis cache, with Open-Meteo as the external provider) and a chart of average July temperatures, where Cairo (35 °C) is the hottest city.\n\nLocalised labels: 天気 · الطقس · Wetter 🌦️ — all render correctly.");

const tr = path.join(trDir, `${SESSION}.jsonl`);
fs.writeFileSync(tr, main.map((x) => JSON.stringify(x)).join("\n") + "\n");
const adir = path.join(trDir, SESSION, "subagents");
fs.mkdirSync(adir, { recursive: true });
let sn = 0;
const sub = [
  { type: "user", message: { role: "user", content: "Open the dashboard at 375 px wide and report layout problems." } },
  { type: "assistant", message: { model: "claude-sample", content: [{ type: "tool_use", id: "m1", name: "mcp__Claude_Browser__resize_window", input: { preset: "mobile" } }] } },
  { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "m1", content: "resized" }] } },
  { type: "assistant", message: { model: "claude-sample", content: [{ type: "tool_use", id: "m2", name: "mcp__Claude_Browser__computer", input: { action: "screenshot" } }] } },
  { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "m2", content: [b64(img.mobile)] }] } },
  { type: "assistant", message: { model: "claude-sample", content: [{ type: "text", text: "Mobile check (375 px): the header collapses to a ☰ menu, the temperature card stacks above the chart, and nothing overflows horizontally. No problems found." }] } },
].map((o) => ({ cwd: proj, sessionId: SESSION, isSidechain: true, agentId: "b7e2c41f9a3d5068", timestamp: new Date(Date.UTC(2026, 4, 12, 14, 9) + sn++ * 5000).toISOString(), ...o }));
fs.writeFileSync(path.join(adir, "agent-b7e2c41f9a3d5068.jsonl"), sub.map((x) => JSON.stringify(x)).join("\n") + "\n");
fs.writeFileSync(path.join(adir, "agent-b7e2c41f9a3d5068.meta.json"), JSON.stringify({ agentType: "general-purpose", description: "Check mobile layout", toolUseId: "a1" }));

// ---- exports ---------------------------------------------------------------------------
const exp = path.join(base, "out");
fs.mkdirSync(exp);
const names = { "/handoff all html": "sample-full.html", "/handoff all pdf": "sample-full.pdf", "/handoff clean all html": "sample-clean.html", "/handoff clean all pdf": "sample-clean.pdf", "/handoff all": "sample-full.txt" };
for (const [cmd, name] of Object.entries(names)) {
  const env = { ...process.env, HANDOFF_OUT_DIR: exp, TMP: tmp, TEMP: tmp, TMPDIR: tmp, USERPROFILE: home, HOME: home };
  const r = spawnSync(process.execPath, [path.join(__dirname, "..", "src", "handoff.js")], { input: JSON.stringify({ hook_event_name: "UserPromptSubmit", prompt: cmd, transcript_path: tr, cwd: proj, session_id: SESSION }), encoding: "utf8", env });
  const reason = JSON.parse(r.stdout).reason;
  const file = reason.split("\n")[0];
  if (!file.endsWith(path.extname(name))) throw new Error(cmd + ": " + reason);
  fs.copyFileSync(file, path.join(OUT, name));
  console.log(cmd.padEnd(24), "->", name, "|", reason.split("\n").slice(1, 3).join(" | "));
}
fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
