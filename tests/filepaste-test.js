#!/usr/bin/env node
// Real paste test (v1.4.0), CI runners only: copies export files to the runner's REAL clipboard
// with handoff's own copyFileToClipboard, presses a real Ctrl+V / Cmd+V from the operating
// system into real browsers, and checks that the page received the file itself (name, type,
// size, first bytes) and nothing else. It overwrites the system clipboard, so it refuses to
// run anywhere but a GitHub Actions runner. Not part of `npm test`.
//
// Required: every browser installed on the runner receives every file (Unicode, spaces and
// shell metacharacters in the path; a 20 MB file). Informational only: Edge on Linux (it does
// not open a window on the runner), Firefox on macOS (investigated: see FIREFOX_MAC_REPS), and
// Wayland (sway headless: read-back and a real paste).
"use strict";
const nfc = (s) => String(s || "").normalize("NFC");
if (process.env.GITHUB_ACTIONS !== "true") { console.error("filepaste-test: CI only (it overwrites the system clipboard)"); process.exit(2); }
const fs = require("fs"), os = require("os"), path = require("path"), http = require("http");
const { spawn, spawnSync } = require("child_process");
const H = require(path.join(__dirname, "..", "src", "handoff.js"));
const WIN = process.platform === "win32", MAC = process.platform === "darwin";

const work = fs.mkdtempSync(path.join(os.tmpdir(), "fpaste-"));
const NASTY = WIN ? "out ünï 日本 🙂 $(touch PWNED) `x` ; & %COMSPEC% 'q' [a] {b} !x" : "out ünï 日本 🙂 $(touch PWNED) `x` ; & | <> \"q\" 'q' [a] {b} !x";
const dir = path.join(work, NASTY);
fs.mkdirSync(dir);
const pdfHead = "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\n";
const files = {
  pdf: path.join(dir, "proj ü 日本_2026-12-12_10-00-00_3tasks_clean.pdf"),
  html: path.join(dir, "proj ü 日本_2026-12-12_10-00-00_3tasks_clean.html"),
  large: path.join(dir, "proj_2026-12-12_10-00-00_all.pdf"),
};
fs.writeFileSync(files.pdf, pdfHead + "trailer<</Root 1 0 R>>\n%%EOF\n");
fs.writeFileSync(files.html, "<!doctype html><title>probe</title><p>PROBE-HTML-BODY</p>\n");
fs.writeFileSync(files.large, Buffer.concat([Buffer.from(pdfHead + "%"), Buffer.alloc(20 * 1024 * 1024, 0x41), Buffer.from("\ntrailer<</Root 1 0 R>>\n%%EOF\n")]));

let pageHtml = "", lastResult = null, loads = 0;
const server = http.createServer((req, res) => {
  if (req.method === "POST") { let b = ""; req.on("data", (d) => { b += d; }); req.on("end", () => { lastResult = JSON.parse(b); res.end("ok"); }); return; }
  loads++;
  res.setHeader("content-type", "text/html; charset=utf-8"); res.end(pageHtml.replace("LOAD_ID", String(loads)));
});
pageHtml = `<!doctype html><meta charset="utf-8"><textarea id="t" autofocus></textarea><script>
const LOAD = LOAD_ID;
document.addEventListener("paste", (e) => {
  const d = e.clipboardData, fl = [...d.files];
  const r = { load: LOAD, types: [...d.types], items: [...d.items].map((i) => i.kind + ":" + i.type), text: d.getData("text/plain").slice(0, 300), uris: d.getData("text/uri-list").slice(0, 300), files: [] };
  Promise.all(fl.map(async (f) => { const b = new Uint8Array(await f.arrayBuffer()); return { name: f.name, type: f.type, size: f.size, head: String.fromCharCode(...b.slice(0, 15)) }; }))
    .then((x) => { r.files = x; }, (err) => { r.error = String(err); })
    .then(() => fetch("/result", { method: "POST", body: JSON.stringify(r) }));
});
</script>`;
let pageUrl = "";

function run(file, args, opts = {}) {
  const r = spawnSync(file, args, { encoding: "utf8", timeout: 30000, windowsHide: true, ...opts });
  return { status: r.status, out: (r.stdout || "").trim(), err: (r.stderr || "").trim().slice(0, 400) };
}
const PS = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");

// Test-only read-back of what is on the clipboard now (handoff itself never reads it).
function readBack() {
  if (WIN) return run(PS, ["-NoLogo", "-NoProfile", "-NonInteractive", "-STA", "-Command", "[Console]::OutputEncoding = [Text.Encoding]::UTF8; Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Clipboard]::GetFileDropList() | ForEach-Object { $_ }"]).out;
  if (MAC) return run("/usr/bin/osascript", ["-l", "JavaScript", "-e", "ObjC.import('AppKit'); var u = $.NSPasteboard.generalPasteboard.readObjectsForClassesOptions($([$.NSURL]), $()); u.count ? u.objectAtIndex(0).path.js : ''"]).out;
  return decodeURI(run("/usr/bin/xclip", ["-selection", "clipboard", "-o", "-t", "text/uri-list"]).out.replace(/^file:\/\//, "").trim());
}

const browsers = {
  win32: { chrome: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", edge: "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe", firefox: "C:\\Program Files\\Mozilla Firefox\\firefox.exe" },
  darwin: { chrome: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", edge: "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge", firefox: "/Applications/Firefox.app/Contents/MacOS/firefox", safari: "/Applications/Safari.app/Contents/MacOS/Safari" },
  linux: { chrome: "/usr/bin/google-chrome", firefox: "/usr/bin/firefox", edge: "/usr/bin/microsoft-edge" },
}[process.platform];
const informational = (name) => (process.platform === "linux" && name === "edge") || (MAC && name === "firefox");

const FIREFOX_PREFS = ['user_pref("browser.shell.checkDefaultBrowser", false);', 'user_pref("browser.startup.homepage_override.mstone", "ignore");', 'user_pref("browser.aboutwelcome.enabled", false);', 'user_pref("datareporting.policy.dataSubmissionPolicyBypassNotification", true);', 'user_pref("toolkit.telemetry.reportingpolicy.firstRun", false);', 'user_pref("trailhead.firstrun.didSeeAboutWelcome", true);', 'user_pref("browser.startup.firstrunSkipsHomepage", true);'].join("\n");
function launch(name, exe) {
  const prof = fs.mkdtempSync(path.join(work, "prof-"));
  if (name === "firefox") { fs.writeFileSync(path.join(prof, "user.js"), FIREFOX_PREFS); return spawn(exe, ["-no-remote", "-profile", prof, "-new-window", pageUrl], { stdio: "ignore" }); }
  if (name === "safari") return spawn("/usr/bin/open", ["-a", "Safari", pageUrl], { stdio: "ignore" });
  return spawn(exe, [`--user-data-dir=${prof}`, "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--password-store=basic", "--use-mock-keychain", "--new-window", pageUrl], { stdio: "ignore" });
}
function osPaste(name) {
  if (WIN) return run(PS, ["-NoLogo", "-NoProfile", "-NonInteractive", "-STA", "-Command", "-"], { input: [
    "Add-Type -AssemblyName System.Windows.Forms",
    "$ws = New-Object -ComObject WScript.Shell",
    `$p = $null; for ($i = 0; $i -lt 20 -and -not $p; $i++) { $p = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.ProcessName -match '${name === "firefox" ? "firefox" : name === "edge" ? "msedge" : "chrome"}' } | Select-Object -First 1; if (-not $p) { Start-Sleep -Milliseconds 500 } }`,
    "if ($p) { [void]$ws.AppActivate($p.Id) }",
    "Start-Sleep -Milliseconds 800",
    "[System.Windows.Forms.SendKeys]::SendWait('^v')",
    "'sent ' + [bool]$p"].join("\n") + "\n" });
  if (MAC) {
    const app = { firefox: "Firefox", safari: "Safari", chrome: "Google Chrome", edge: "Microsoft Edge" }[name];
    return run("/usr/bin/osascript", ["-e", `tell application "${app}" to activate`, "-e", "delay 0.8", "-e", 'tell application "System Events" to keystroke "v" using command down']);
  }
  const cls = { firefox: "[Ff]irefox", chrome: "[Gg]oogle-chrome", edge: "[Mm]icrosoft-edge|msedge" }[name];
  let w;
  for (let i = 0; i < 20 && !w; i++) { w = run("/usr/bin/xdotool", ["search", "--onlyvisible", "--class", cls]).out.split("\n").filter(Boolean).pop(); if (!w) spawnSync("/bin/sleep", ["0.5"]); }
  if (!w) return { status: 1, err: "no window" };
  run("/usr/bin/xdotool", ["windowfocus", "--sync", w]);
  return run("/usr/bin/xdotool", ["key", "--window", w, "ctrl+v"]);
}
function quit(name, child) {
  try { child.kill(); } catch {}
  if (MAC) run("/usr/bin/osascript", ["-e", `tell application "${{ firefox: "Firefox", safari: "Safari", chrome: "Google Chrome", edge: "Microsoft Edge" }[name]}" to quit`]);
  if (WIN) run("C:\\Windows\\System32\\taskkill.exe", ["/F", "/IM", name === "firefox" ? "firefox.exe" : name === "edge" ? "msedge.exe" : "chrome.exe"]);
  if (process.platform === "linux") run("/usr/bin/pkill", ["-f", "prof-"]);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function paste(name, exe) {
  lastResult = null;
  const before = loads;
  const child = launch(name, exe);
  child.on("error", () => {});
  for (let i = 0; i < 60 && loads === before; i++) await sleep(250); // the page has loaded
  await sleep(name === "firefox" || name === "safari" ? 3000 : 1500);
  let k = osPaste(name);
  for (let i = 0; i < 60 && !lastResult; i++) await sleep(250);
  // No paste event at all means the automated key press did not reach the page (window focus
  // on the CI desktop), not a clipboard result: an empty clipboard still fires a paste event.
  // Press it once more; an empty or wrong paste still fails.
  let keyRetried = false;
  if (!lastResult) { keyRetried = true; k = osPaste(name); for (let i = 0; i < 40 && !lastResult; i++) await sleep(250); }
  let retry;
  if (lastResult && !(lastResult.files || []).length && MAC && name === "firefox") {
    const first = lastResult; lastResult = null;
    await sleep(1000); osPaste(name);
    for (let i = 0; i < 40 && !lastResult; i++) await sleep(250);
    retry = { files: ((lastResult || {}).files || []).length, types: (lastResult || {}).types };
    lastResult = first;
  }
  const r = lastResult ? { ...lastResult, thisLoad: loads, ...(retry ? { retry } : {}), ...(keyRetried ? { keyRetried } : {}) } : { error: "no paste event", key: k, pageLoaded: loads > before };
  quit(name, child);
  await sleep(2000);
  return r;
}

const results = [];
const log = (o) => { results.push(o); console.log(JSON.stringify(o)); };

(async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  pageUrl = `http://127.0.0.1:${server.address().port}/paste.html`;
  console.log("platform", process.platform, os.release(), "node", process.version);

  // 1. handoff's own copy, then a read-back: the clipboard holds exactly this file.
  for (const [kind, file] of Object.entries(files)) {
    const c = H.copyFileToClipboard(file);
    const back = readBack();
    log({ step: "copy+readback", kind, ok: c.ok && nfc(back) === nfc(file), copy: c, readBack: nfc(back) === nfc(file) ? "same path" : back });
  }

  // 2. Real keystrokes into real browsers.
  for (const [name, exe] of Object.entries(browsers)) {
    if (!fs.existsSync(exe)) { log({ step: "paste", browser: name, skipped: "not installed" }); continue; }
    H.copyFileToClipboard(files.html); await paste(name, exe); // warm-up: the first launch creates the profile
    const reps = MAC && name === "firefox" ? Number(process.env.FIREFOX_MAC_REPS || 8) : 2;
    for (let i = 0; i < reps; i++) for (const [kind, file] of Object.entries(files)) {
      const c = H.copyFileToClipboard(file);
      const got = await paste(name, exe);
      const f = (got.files || [])[0];
      const size = fs.statSync(file).size;
      const ok = c.ok && !!f && got.files.length === 1 && nfc(f.name) === nfc(path.basename(file)) && f.size === size && (kind === "html" ? f.head.startsWith("<!doctype") : f.head.startsWith("%PDF-")) && !got.text && !got.uris;
      log({ step: "paste", browser: name, kind, rep: i, ok, informational: informational(name), copy: c.ok ? c.tool : c.why, got: { ...got, files: (got.files || []).map((x) => ({ ...x, name: nfc(x.name) === nfc(path.basename(file)) ? "(same name)" : x.name })) } });
    }
  }

  // 3. Deleted after copying: the clipboard still names the file, but there is nothing to paste.
  if (fs.existsSync(browsers.chrome)) {
    const gone = path.join(dir, "deleted after copy.pdf");
    fs.writeFileSync(gone, pdfHead);
    H.copyFileToClipboard(gone);
    fs.unlinkSync(gone);
    const got = await paste("chrome", browsers.chrome);
    log({ step: "deleted-after-copy", browser: "chrome", informational: true, receivedFiles: (got.files || []).length, got });
  }

  // 4. Wayland (informational): handoff's wl-copy under a headless sway, a read-back, and real
  // keystrokes (wtype) into Chrome and Firefox running as Wayland clients.
  if (process.platform === "linux" && fs.existsSync("/usr/bin/sway") && fs.existsSync("/usr/bin/wl-copy")) {
    const xdg = fs.mkdtempSync(path.join(work, "xdg-"));
    fs.chmodSync(xdg, 0o700);
    const conf = path.join(work, "sway.conf");
    fs.writeFileSync(conf, "output * resolution 1280x800\n");
    const senv = { ...process.env, XDG_RUNTIME_DIR: xdg, WLR_BACKENDS: "headless", WLR_LIBINPUT_NO_DEVICES: "1", WLR_RENDERER: "pixman", DISPLAY: "" };
    const weston = spawn("/usr/bin/sway", ["-c", conf], { env: senv, stdio: "ignore" });
    let sock = "";
    for (let i = 0; i < 40 && !sock; i++) { await sleep(250); sock = (fs.readdirSync(xdg).find((n) => /^wayland-\d+$/.test(n)) || ""); }
    const wenv = { ...senv, WAYLAND_DISPLAY: sock };
    const saved = { ...process.env };
    Object.assign(process.env, wenv);
    const prog = H.fileClipboardProgram(files.pdf, wenv, "linux");
    const c = H.copyFileToClipboard(files.pdf);
    const back = run("/usr/bin/wl-paste", ["--type", "text/uri-list"], { env: wenv, timeout: 5000 });
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
    log({ step: "wayland-readback", informational: true, socket: sock, tool: prog.tool || prog.why, copy: c, ok: c.ok && decodeURI(back.out.replace(/^file:\/\//, "").trim()) === files.pdf, readBack: back });
    if (c.ok && fs.existsSync("/usr/bin/wtype")) {
      for (const [name, args] of [["chrome", ["--ozone-platform=wayland"]], ["firefox", []]]) {
        const exe = browsers[name];
        if (!fs.existsSync(exe)) continue;
        for (const [kind, file] of [["pdf", files.pdf], ["html", files.html]]) {
          Object.assign(process.env, wenv);
          const cc = H.copyFileToClipboard(file);
          for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
          Object.assign(process.env, saved);
          lastResult = null;
          const prof = fs.mkdtempSync(path.join(work, "wprof-"));
          const env = name === "firefox" ? { ...wenv, MOZ_ENABLE_WAYLAND: "1" } : wenv;
          if (name === "firefox") fs.writeFileSync(path.join(prof, "user.js"), FIREFOX_PREFS);
          const child = spawn(exe, name === "firefox" ? ["-no-remote", "-profile", prof, pageUrl] : [...args, `--user-data-dir=${prof}`, "--no-first-run", "--no-default-browser-check", pageUrl], { env, stdio: "ignore" });
          child.on("error", () => {});
          await sleep(name === "firefox" ? 10000 : 7000);
          const k = run("/usr/bin/wtype", ["-M", "ctrl", "v", "-m", "ctrl"], { env: wenv });
          for (let i = 0; i < 40 && !lastResult; i++) await sleep(250);
          const got = lastResult || { error: "no paste event", key: k };
          try { child.kill("SIGKILL"); } catch {}
          run("/usr/bin/pkill", ["-f", "wprof-"]);
          await sleep(1500);
          const fl = (got.files || [])[0];
          log({ step: "wayland-paste", informational: true, browser: name, kind, copy: cc.ok ? cc.tool : cc.why, ok: !!fl && nfc(fl.name) === nfc(path.basename(file)) && fl.size === fs.statSync(file).size, got: { ...got, files: (got.files || []).map((x) => ({ ...x, name: "(" + (nfc(x.name) === nfc(path.basename(file)) ? "same" : "other") + " name)" })) } });
        }
      }
    }
    try { weston.kill(); } catch {}
  }

  server.close();
  const required = results.filter((r) => !r.skipped && !r.informational && r.step !== "deleted-after-copy");
  const failed = required.filter((r) => !r.ok);
  const info = results.filter((r) => r.informational && "ok" in r);
  console.log(`SUMMARY ${process.platform}: ${required.length - failed.length} of ${required.length} required checks passed; informational: ${info.filter((r) => r.ok).length} of ${info.length}`);
  for (const [name] of Object.entries(browsers)) {
    const rs = results.filter((r) => r.step === "paste" && r.browser === name && "ok" in r);
    if (rs.length) console.log(`  ${name}: ${rs.filter((r) => r.ok).length} of ${rs.length} pastes delivered the file${informational(name) ? " (informational)" : ""}`);
  }
  fs.writeFileSync(path.join(process.env.RUNNER_TEMP || work, "filepaste-test.json"), JSON.stringify(results, null, 2));
  console.log(failed.length ? `${failed.length} filepaste-test CHECK(S) FAILED` : "ALL filepaste-test CHECKS PASSED");
  process.exit(failed.length ? 1 : 0);
})();
