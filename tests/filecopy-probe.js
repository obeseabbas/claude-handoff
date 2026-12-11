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
const page = path.join(work, "paste.html");
fs.writeFileSync(page, `<!doctype html><meta charset="utf-8"><textarea id="t" autofocus></textarea><script>
window.R = null;
document.addEventListener("paste", (e) => {
  const d = e.clipboardData, fl = [...d.files];
  const r = { types: [...d.types], items: [...d.items].map((i) => i.kind + ":" + i.type), text: d.getData("text/plain").slice(0, 200), uris: d.getData("text/uri-list").slice(0, 200), files: [] };
  Promise.all(fl.map(async (f) => { const b = new Uint8Array(await f.arrayBuffer()); return { name: f.name, type: f.type, size: f.size, head: String.fromCharCode(...b.slice(0, 15)) }; }))
    .then((x) => { r.files = x; window.R = r; }, (err) => { r.error = String(err); window.R = r; });
});
</script>`);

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
  linux: { chrome: "/usr/bin/google-chrome", edge: "/usr/bin/microsoft-edge", chromium: "/usr/bin/chromium" },
}[process.platform];

function pasteIn(exe, label) {
  return new Promise((resolve) => {
    const prof = fs.mkdtempSync(path.join(work, "prof-"));
    const child = spawn(exe, [`--user-data-dir=${prof}`, "--remote-debugging-pipe", "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-sync", "--password-store=basic", "--use-mock-keychain", pathToFileURL(page).href],
      { stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"] });
    let buf = "", id = 0, done = false, stderr = "";
    const pending = new Map();
    child.stderr.on("data", (d) => { stderr = (stderr + d).slice(-2000); });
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
        target = ((t.result || {}).targetInfos || []).find((x) => x.type === "page" && /paste\.html/.test(x.url));
        if (!target) await new Promise((r) => setTimeout(r, 200));
      }
      if (!target) return finish({ error: "page not found" });
      const { result: { sessionId } } = await send("Target.attachToTarget", { targetId: target.targetId, flatten: true });
      await send("Page.bringToFront", {}, sessionId);
      await send("Runtime.evaluate", { expression: "document.getElementById('t').focus(); document.hasFocus()" }, sessionId);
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
      finish({ error: "no paste event", textarea: ta.result && ta.result.result && ta.result.result.value });
    })().catch((e) => { clearTimeout(timer); finish({ error: String(e) }); });
  });
}

(async () => {
  console.log("platform", process.platform, os.release(), "node", process.version);
  for (const [name, exe] of Object.entries(browsers)) {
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
  const okCount = results.filter((r) => r.ok).length;
  console.log(`SUMMARY ${process.platform}: ${okCount} of ${results.filter((r) => !r.skipped).length} pastes delivered the file`);
  fs.writeFileSync(path.join(process.env.RUNNER_TEMP || work, "filecopy-probe.json"), JSON.stringify(results, null, 2));
  process.exit(0);
})();
