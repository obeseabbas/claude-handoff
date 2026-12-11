// Investigation probe (not part of npm test): can a generated file be put on the system clipboard
// as a file attachment, and does a real browser receive it as a file on Ctrl+V?
// It writes to the system clipboard, so it refuses to run anywhere but a GitHub Actions runner.
"use strict";
if (process.env.GITHUB_ACTIONS !== "true") { console.error("filecopy-probe: CI only (it overwrites the system clipboard)"); process.exit(2); }
const fs = require("fs"), os = require("os"), path = require("path"), { spawn, spawnSync } = require("child_process");
const { pathToFileURL } = require("url");

const work = fs.mkdtempSync(path.join(os.tmpdir(), "fcprobe-"));
const pdfBytes = Buffer.from("%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n");
const files = {
  pdf: path.join(work, "proj_2026-12-11_10-00-00_3tasks_clean.pdf"),
  html: path.join(work, "proj_2026-12-11_10-00-00_3tasks_clean.html"),
};
fs.writeFileSync(files.pdf, pdfBytes);
fs.writeFileSync(files.html, "<!doctype html><title>probe</title><p>PROBE-HTML-BODY</p>\n");
const http = require("http");
let pageHtml = "", lastResult = null;
const server = http.createServer((req, res) => {
  if (req.method === "POST") { let b = ""; req.on("data", (d) => { b += d; }); req.on("end", () => { lastResult = JSON.parse(b); res.end("ok"); }); return; }
  res.setHeader("content-type", "text/html; charset=utf-8"); res.end(pageHtml);
});
let pageUrl = "";
const page = path.join(work, "paste.html");
pageHtml = (`<!doctype html><meta charset="utf-8"><textarea id="t" autofocus></textarea><script>
window.R = null;
document.addEventListener("paste", (e) => {
  const d = e.clipboardData, fl = [...d.files];
  const r = { types: [...d.types], items: [...d.items].map((i) => i.kind + ":" + i.type), text: d.getData("text/plain").slice(0, 200), uris: d.getData("text/uri-list").slice(0, 200), files: [] };
  Promise.all(fl.map(async (f) => { const b = new Uint8Array(await f.arrayBuffer()); return { name: f.name, type: f.type, size: f.size, head: String.fromCharCode(...b.slice(0, 15)) }; }))
    .then((x) => { r.files = x; window.R = r; fetch("/result", { method: "POST", body: JSON.stringify(r) }); }, (err) => { r.error = String(err); window.R = r; fetch("/result", { method: "POST", body: JSON.stringify(r) }); });
});
</script>`);
fs.writeFileSync(page, pageHtml);

const results = [];
const log = (o) => { results.push(o); console.log(JSON.stringify(o)); };

// ---- clipboard setters (candidates for the implementation) ----
function run(file, args, opts = {}) {
  const r = spawnSync(file, args, { encoding: "utf8", timeout: 20000, windowsHide: true, ...opts });
  return { status: r.status, out: (r.stdout || "").trim(), err: (r.stderr || "").trim().slice(0, 400), error: r.error && r.error.message };
}
const PS = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
const PS_SET = [
  "$ErrorActionPreference = 'Stop'",
  "Add-Type -AssemblyName System.Windows.Forms",
  "$f = New-Object System.Collections.Specialized.StringCollection",
  "[void]$f.Add($env:HANDOFF_CLIP_FILE)",
  "$d = New-Object System.Windows.Forms.DataObject",
  "$d.SetFileDropList($f)",
  "$d.SetData('Preferred DropEffect', (New-Object System.IO.MemoryStream(,[byte[]](1,0,0,0))))",
  "[System.Windows.Forms.Clipboard]::SetDataObject($d, $true)",
  "'ok'",
].join("\n") + "\n";
const JXA_SET = "ObjC.import('AppKit'); function run(argv) { const pb = $.NSPasteboard.generalPasteboard; pb.clearContents; return pb.writeObjects($([$.NSURL.fileURLWithPath(argv[0])])) ? 'ok' : 'fail'; }";
const AS_SET = "on run argv\nset the clipboard to (POSIX file (item 1 of argv))\nreturn \"ok\"\nend run";
const setters = {
  win32: {
    "powershell-filedrop": (p) => run(PS, ["-NoLogo", "-NoProfile", "-NonInteractive", "-STA", "-Command", "-"], { input: PS_SET, env: { ...process.env, HANDOFF_CLIP_FILE: p } }),
  },
  darwin: {
    "jxa-nsurl": (p) => run("/usr/bin/osascript", ["-l", "JavaScript", "-e", JXA_SET, p]),
    "applescript-posixfile": (p) => run("/usr/bin/osascript", ["-e", AS_SET, p]),
  },
  linux: {
    "xclip-uri-list": (p) => xclipSet("text/uri-list", pathToFileURL(p).href + "\r\n"),
    "xclip-gnome-copied-files": (p) => xclipSet("x-special/gnome-copied-files", "copy\n" + pathToFileURL(p).href),
  },
}[process.platform];
function xclipSet(type, data) {
  // xclip keeps serving the selection in a background child after the parent exits.
  return run("/usr/bin/xclip", ["-selection", "clipboard", "-t", type, "-i"], { input: data, timeout: 5000 });
}
function readBack() {
  if (process.platform === "win32") return run(PS, ["-NoLogo", "-NoProfile", "-NonInteractive", "-STA", "-Command", "Get-Clipboard -Format FileDropList | ForEach-Object FullName; Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Clipboard]::GetDataObject().GetFormats() -join ','"]).out;
  if (process.platform === "darwin") return run("/usr/bin/osascript", ["-l", "JavaScript", "-e", "ObjC.import('AppKit'); $.NSPasteboard.generalPasteboard.types.js.map((t) => t.js).join(',')"]).out;
  return run("/usr/bin/xclip", ["-selection", "clipboard", "-o", "-t", "TARGETS"]).out.replace(/\n/g, ",");
}

// ---- browsers, driven over the DevTools pipe (no WebSocket, no dependencies) ----
const browsers = {
  win32: { chrome: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", edge: "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" },
  darwin: { chrome: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", edge: "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge" },
  linux: { chrome: "/usr/bin/google-chrome", edge: "/usr/bin/microsoft-edge" },
}[process.platform];
const keyBrowsers = {
  win32: { chrome: browsers.chrome, edge: browsers.edge, firefox: "C:\\Program Files\\Mozilla Firefox\\firefox.exe" },
  darwin: { chrome: browsers.chrome, edge: browsers.edge, firefox: "/Applications/Firefox.app/Contents/MacOS/firefox", safari: "/Applications/Safari.app/Contents/MacOS/Safari" },
  linux: { chrome: browsers.chrome, edge: browsers.edge, firefox: "/usr/bin/firefox" },
}[process.platform];

function pasteIn(exe, label) {
  return new Promise((resolve) => {
    const prof = fs.mkdtempSync(path.join(work, "prof-"));
    const child = spawn(exe, [`--user-data-dir=${prof}`, "--remote-debugging-pipe", "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-sync", "--password-store=basic", "--use-mock-keychain", pageUrl],
      { stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"] });
    let buf = "", id = 0, done = false, stderr = "", diag = "";
    const pending = new Map();
    child.stderr.on("data", (d) => { stderr = (stderr + d).slice(-2000); });
    for (const s of [child.stdio[3], child.stdio[4], child.stderr]) s.on("error", () => {});
    child.stdio[4].on("data", (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf("\0")) >= 0) {
        const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
        if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
      }
    });
    const send = (method, params = {}, sessionId) => new Promise((res) => { const n = ++id; pending.set(n, res); child.stdio[3].write(JSON.stringify({ id: n, method, params, sessionId }) + "\0"); });
    const finish = (r) => { if (done) return; done = true; try { child.kill(); } catch {} resolve(r); };
    const timer = setTimeout(() => finish({ error: "timeout", stderr: stderr.slice(-400) }), 45000);
    child.on("error", (e) => { clearTimeout(timer); finish({ error: e.message }); });
    (async () => {
      let target;
      for (let k = 0; k < 100 && !target; k++) {
        const t = await send("Target.getTargets");
        target = ((t.result || {}).targetInfos || []).find((x) => x.type === "page" && x.url.startsWith(pageUrl));
        if (!target) await new Promise((r) => setTimeout(r, 200));
      }
      if (!target) return finish({ error: "page not found" });
      const { result: { sessionId } } = await send("Target.attachToTarget", { targetId: target.targetId, flatten: true });
      await send("Page.bringToFront", {}, sessionId);
      const fo = await send("Runtime.evaluate", { expression: "document.getElementById('t').focus(); JSON.stringify({ focus: document.hasFocus(), vis: document.visibilityState })", returnByValue: true }, sessionId);
      diag = fo.result && fo.result.result && fo.result.result.value;
      const mod = process.platform === "darwin" ? 4 : 2;
      await send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "v", code: "KeyV", windowsVirtualKeyCode: 86, modifiers: mod, commands: ["paste"] }, sessionId);
      await send("Input.dispatchKeyEvent", { type: "keyUp", key: "v", code: "KeyV", windowsVirtualKeyCode: 86, modifiers: mod }, sessionId);
      for (let k = 0; k < 40; k++) {
        const v = await send("Runtime.evaluate", { expression: "JSON.stringify(window.R)", returnByValue: true }, sessionId);
        const s = v.result && v.result.result && v.result.result.value;
        if (s && s !== "null") { clearTimeout(timer); return finish(JSON.parse(s)); }
        await new Promise((r) => setTimeout(r, 250));
      }
      const ta = await send("Runtime.evaluate", { expression: "document.getElementById('t').value.slice(0,200)", returnByValue: true }, sessionId);
      clearTimeout(timer);
      finish({ error: "no paste event", diag, textarea: ta.result && ta.result.result && ta.result.result.value });
    })().catch((e) => { clearTimeout(timer); finish({ error: String(e) }); });
  });
}

// Real Ctrl+V / Cmd+V from the operating system into the browser window.
const FIREFOX_PREFS = ['user_pref("browser.shell.checkDefaultBrowser", false);', 'user_pref("browser.startup.homepage_override.mstone", "ignore");', 'user_pref("browser.aboutwelcome.enabled", false);', 'user_pref("datareporting.policy.dataSubmissionPolicyBypassNotification", true);', 'user_pref("toolkit.telemetry.reportingpolicy.firstRun", false);', 'user_pref("trailhead.firstrun.didSeeAboutWelcome", true);', 'user_pref("browser.startup.firstrunSkipsHomepage", true);'].join("\n");
function launchFor(name, exe) {
  const prof = fs.mkdtempSync(path.join(work, "kprof-"));
  if (name === "firefox") { fs.writeFileSync(path.join(prof, "user.js"), FIREFOX_PREFS); return spawn(exe, ["-no-remote", "-profile", prof, "-new-window", pageUrl], { stdio: "ignore" }); }
  if (name === "safari") return spawn("/usr/bin/open", ["-a", "Safari", pageUrl], { stdio: "ignore" });
  return spawn(exe, [`--user-data-dir=${prof}`, "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--password-store=basic", "--use-mock-keychain", "--new-window", pageUrl], { stdio: "ignore" });
}
function osPaste(name, child) {
  if (process.platform === "win32") return run(PS, ["-NoLogo", "-NoProfile", "-NonInteractive", "-STA", "-Command", "-"], { input: [
    "Add-Type -AssemblyName System.Windows.Forms",
    "$ws = New-Object -ComObject WScript.Shell",
    `$p = $null; for ($i = 0; $i -lt 20 -and -not $p; $i++) { $p = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.ProcessName -match '${name === "firefox" ? "firefox" : name === "edge" ? "msedge" : "chrome"}' } | Select-Object -First 1; if (-not $p) { Start-Sleep -Milliseconds 500 } }`,
    "if ($p) { [void]$ws.AppActivate($p.Id) }",
    "Start-Sleep -Milliseconds 800",
    "[System.Windows.Forms.SendKeys]::SendWait('^v')",
    "'sent ' + [bool]$p"].join("\n") + "\n" });
  if (process.platform === "darwin") {
    const app = { firefox: "Firefox", safari: "Safari", chrome: "Google Chrome", edge: "Microsoft Edge" }[name];
    return run("/usr/bin/osascript", ["-e", `tell application "${app}" to activate`, "-e", "delay 0.8", "-e", 'tell application "System Events" to keystroke "v" using command down']);
  }
  const cls = { firefox: "[Ff]irefox", chrome: "[Gg]oogle-chrome", edge: "[Mm]icrosoft-edge|msedge" }[name] || name;
  let w;
  for (let i = 0; i < 20 && !w; i++) { w = run("/usr/bin/xdotool", ["search", "--onlyvisible", "--class", cls]).out.split("\n").filter(Boolean).pop(); if (!w) spawnSync("/bin/sleep", ["0.5"]); }
  if (!w) return { status: 1, err: "no window" };
  run("/usr/bin/xdotool", ["windowfocus", "--sync", w]);
  return run("/usr/bin/xdotool", ["key", "--window", w, "ctrl+v"]);
}
async function keystrokePaste(name, exe) {
  lastResult = null;
  const child = launchFor(name, exe);
  child.on("error", () => {});
  await new Promise((r) => setTimeout(r, name === "firefox" || name === "safari" ? 9000 : 6000));
  const k = osPaste(name, child);
  for (let i = 0; i < 40 && !lastResult; i++) await new Promise((r) => setTimeout(r, 250));
  try { child.kill(); } catch {}
  if (name === "safari") run("/usr/bin/osascript", ["-e", 'tell application "Safari" to quit']);
  if (process.platform === "win32") run("C:\\Windows\\System32\\taskkill.exe", ["/F", "/IM", name === "firefox" ? "firefox.exe" : name === "edge" ? "msedge.exe" : "chrome.exe"]);
  if (process.platform === "linux" && name === "firefox") run("/usr/bin/pkill", ["-f", "kprof-"]);
  await new Promise((r) => setTimeout(r, 1500));
  return lastResult || { error: "no paste event", key: k };
}

(async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  pageUrl = `http://127.0.0.1:${server.address().port}/paste.html`;
  console.log("platform", process.platform, os.release(), "node", process.version);
  for (const [name, exe] of Object.entries(process.env.PROBE_KEYSTROKE_ONLY ? {} : browsers)) {
    if (!fs.existsSync(exe)) { log({ browser: name, skipped: "not installed" }); continue; }
    const v = run(exe, ["--version"]).out;
    for (const [setter, set] of Object.entries(setters)) {
      for (const [kind, file] of Object.entries(files)) {
        const s = set(file);
        const formats = readBack();
        const got = await pasteIn(exe, name);
        const f = (got.files || [])[0];
        const ok = !!f && (got.files || []).length === 1 && f.name === path.basename(file) && f.size === fs.statSync(file).size && (kind === "pdf" ? f.head.startsWith("%PDF-") : f.head.startsWith("<!doctype"));
        log({ ok, browser: name, version: v, setter, kind, setStatus: s.status, setOut: s.out, setErr: s.err, clipboardFormats: formats, paste: got });
      }
    }
  }
  // Round 2: a real keystroke from the operating system, one setter per platform (the first).
  const [setter1, set1] = Object.entries(setters)[0];
  for (const [name, exe] of Object.entries(keyBrowsers)) {
    if (!fs.existsSync(exe)) { log({ mode: "keystroke", browser: name, skipped: "not installed" }); continue; }
    // Warm-up: the first launch of a browser on a fresh machine is slow (profile creation).
    lastResult = null; set1(files.html); await keystrokePaste(name, exe);
    const reps = Number(process.env.PROBE_REPS || 1);
    for (let rr = 0; rr < reps; rr++) for (const [kind, file] of Object.entries(files)) {
      const s = set1(file);
      const got = await keystrokePaste(name, exe);
      const f = (got.files || [])[0];
      const ok = !!f && (got.files || []).length === 1 && f.name === path.basename(file) && f.size === fs.statSync(file).size;
      log({ ok, mode: "keystroke", browser: name, setter: setter1, kind, setStatus: s.status, paste: got });
    }
  }
  server.close();
  const okCount = results.filter((r) => r.ok).length;
  console.log(`SUMMARY ${process.platform}: ${okCount} of ${results.filter((r) => !r.skipped).length} pastes delivered the file`);
  fs.writeFileSync(path.join(process.env.RUNNER_TEMP || work, "filecopy-probe.json"), JSON.stringify(results, null, 2));
  process.exit(0);
})();
