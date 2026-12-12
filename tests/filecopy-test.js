#!/usr/bin/env node
// Tests for `copy` with `html` or `pdf` (v1.4.0): the saved file itself goes to the clipboard as
// a file attachment. The clipboard program is never really run here: the clip-capture.js
// preload records each call instead, so these tests never touch the real clipboard. (A real
// paste into real browsers runs only on CI runners: tests/filepaste-test.js.) Everything runs
// in temporary folders with synthetic transcripts.
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const assert = require("assert");
const { spawnSync } = require("child_process");
const { pathToFileURL } = require("url");

const ROOT = path.join(__dirname, "..");
const HANDOFF = path.join(ROOT, "src", "handoff.js");
const CAPTURE = path.join(__dirname, "fixtures", "clip-capture.js");
const TRAP = path.join(__dirname, "fixtures", "trap.js");
const H = require(HANDOFF);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "handoff-fc-"));
const WIN = process.platform === "win32", MAC = process.platform === "darwin";

let fail = 0, skipped = 0;
const check = (name, fn) => {
  try {
    const r = fn();
    if (typeof r === "string" && r.startsWith("skip")) { skipped++; console.log(`SKIP  ${name} (${r})`); } else console.log(`PASS  ${name}`);
  } catch (err) {
    fail++;
    console.log(`FAIL  ${name}: ${err.message}`);
  }
};

// Unicode, spaces and shell metacharacters in every folder name the export path goes through
// (Windows forbids " < > | * ? in names, so those are left out there).
const NASTY = WIN ? "out ünï 日本 🙂 $(touch PWNED) `touch PWNED` ; & %COMSPEC% 'q' [a] {b} !x" : "out ünï 日本 🙂 $(touch PWNED) `touch PWNED` ; & | <> \"q\" 'q' [a] {b} !x \\ y";

// A synthetic session with three tasks and about 1.5 MB of text.
function session(name, outName = "out") {
  const base = fs.mkdtempSync(path.join(tmp, name + "-"));
  const proj = path.join(base, "proj"), out = path.join(base, outName);
  fs.mkdirSync(proj); fs.mkdirSync(out); fs.mkdirSync(path.join(proj, ".git"));
  const tr = path.join(base, "s.jsonl");
  let n = 0;
  const e = (o) => JSON.stringify({ cwd: proj, timestamp: `2026-01-01T00:00:${String(n++).padStart(2, "0")}.000Z`, ...o });
  const lines = [];
  for (const k of ["ONE", "TWO", "THREE"]) {
    lines.push(e({ type: "user", message: { role: "user", content: `TASK-${k} Ünïcödé 日本語 🙂 $(touch PWNED)` }, origin: { kind: "human" } }));
    lines.push(e({ type: "assistant", message: { model: "m", content: [{ type: "text", text: `REPLY-${k} ` + "lorem ipsum ".repeat(k === "THREE" ? 130000 : 10) + "\npassword=Hunter2FakePw" }] } }));
  }
  fs.writeFileSync(tr, lines.join("\n") + "\n");
  return { base, proj, out, tr };
}

const withoutVars = (env, names) => Object.fromEntries(Object.entries(env).filter(([k]) => !names.some((n) => n.toLowerCase() === k.toLowerCase())));

function run(s, args, opts = {}) {
  const log = path.join(s.base, `clip-${Math.random().toString(16).slice(2)}.log`);
  const pre = opts.trap ? ["--require", TRAP] : ["--require", CAPTURE];
  const env = { ...withoutVars(process.env, Object.keys(opts.env || {})), HANDOFF_OUT_DIR: s.out, HANDOFF_CLIP_LOG: log, HANDOFF_TRAP_LOG: log, HANDOFF_CLIP_MODE: opts.mode || "ok", ...(opts.env || {}) };
  const r = spawnSync(process.execPath, [...pre, HANDOFF], {
    input: JSON.stringify({ hook_event_name: "UserPromptExpansion", command_name: "handoff", command_args: args, transcript_path: s.tr, cwd: s.proj }),
    encoding: "utf8", env, timeout: 90000,
  });
  const o = JSON.parse(r.stdout);
  const file = o.reason.split("\n")[0];
  const calls = fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  return { o, reason: o.reason, file, calls };
}

const fileProg = H.fileClipboardProgram(path.join(tmp, "x.pdf"));
const textProg = H.clipboardProgram();
const mode = (a) => H.detectMode({ hook_event_name: "UserPromptExpansion", command_name: "handoff", command_args: a });
// On Windows the browser can be hidden from handoff, so the PDF falls back to HTML.
const NO_BROWSER = WIN ? { ProgramFiles: "C:\\Nowhere", "ProgramFiles(x86)": "C:\\Nowhere", ProgramW6432: "C:\\Nowhere", LOCALAPPDATA: "C:\\Nowhere" } : null;

check("parser: copy combines with html and pdf, clean, all and a number, in any order", () => {
  const ok = {
    "copy pdf": { all: false, clean: false, copy: true, format: "pdf" },
    "pdf copy": { all: false, clean: false, copy: true, format: "pdf" },
    "copy html": { all: false, clean: false, copy: true, format: "html" },
    "3 copy pdf": { all: false, clean: false, copy: true, format: "pdf", tasks: 3 },
    "clean 3 copy pdf": { all: false, clean: true, copy: true, format: "pdf", tasks: 3 },
    "pdf 3 copy clean": { all: false, clean: true, copy: true, format: "pdf", tasks: 3 },
    "clean 3 copy html": { all: false, clean: true, copy: true, format: "html", tasks: 3 },
    "html clean all copy": { all: true, clean: true, copy: true, format: "html" },
    "COPY PDF ALL": { all: true, clean: false, copy: true, format: "pdf" },
  };
  for (const [a, want] of Object.entries(ok)) assert.deepStrictEqual(mode(a), want, a);
  for (const a of ["copy copy pdf", "copy pdf pdf", "copy html pdf", "pdf copy html", "all 3 copy pdf", "copy pdf 0", "copy pdf 2 3", "copypdf", "copy-pdf", "copy pdf please"])
    assert.strictEqual(mode(a), "usage", a);
  assert.deepStrictEqual(H.detectMode({ hook_event_name: "UserPromptSubmit", prompt: "/handoff clean 3 copy pdf" }), ok["clean 3 copy pdf"]);
});

check("usage text: copy is described with html and pdf (no longer 'cannot be combined')", () => {
  const s = session("usage");
  const r = run(s, "copy html pdf", { trap: true });
  assert.ok(/with html or pdf the file itself/.test(r.reason) && !/cannot be combined/.test(r.reason), r.reason);
  assert.deepStrictEqual(fs.readdirSync(s.out), []);
  assert.deepStrictEqual(r.calls, []);
});

check("the program for a file: a fixed system program, a constant script, the path only as data", () => {
  const a = path.join(tmp, "a.pdf"), b = path.join(tmp, "b ü $(x).html");
  if (WIN) {
    const p = H.fileClipboardProgram(a, { ...process.env, SystemRoot: "C:\\Windows" }, "win32");
    assert.strictEqual(p.file.toLowerCase(), "c:\\windows\\system32\\windowspowershell\\v1.0\\powershell.exe");
    assert.deepStrictEqual(p.args.slice(0, -1), ["-NoLogo", "-NoProfile", "-NonInteractive", "-STA", "-Command"]);
    const q = H.fileClipboardProgram(b, { ...process.env, SystemRoot: "C:\\Windows" }, "win32");
    assert.strictEqual(p.args.at(-1), q.args.at(-1), "the script depends on the file");
    assert.ok(!p.args.join(" ").includes(tmp) && p.fullEnv.HANDOFF_CLIP_FILE === a && q.fullEnv.HANDOFF_CLIP_FILE === b);
    assert.ok(!/ExecutionPolicy|Bypass|EncodedCommand|-File\b|Invoke-Expression|\biex\b|Add-Type|New-Object|Import-Module/i.test(p.args.join(" ")), "a policy bypass, encoded command, cmdlet or eval in the PowerShell call");
    assert.strictEqual(p.fullEnv.PSModulePath.toLowerCase(), "c:\\windows\\system32\\windowspowershell\\v1.0\\modules");
    // Any spelling of the overridden names is replaced, not duplicated.
    const r = H.fileClipboardProgram(a, { SystemRoot: "C:\\Windows", PSMODULEPATH: "C:\\evil", handoff_clip_file: "C:\\other.pdf", __PSLockdownPolicy: "4" }, "win32");
    assert.deepStrictEqual(Object.keys(r.fullEnv).filter((k) => /^(psmodulepath|handoff_clip_file)$/i.test(k)).sort(), ["HANDOFF_CLIP_FILE", "PSModulePath"]);
    assert.strictEqual(r.fullEnv.__PSLockdownPolicy, "4", "a PowerShell lockdown setting was dropped");
  }
  // Every platform: relative, network or missing Windows folders are refused.
  for (const bad of ["Windows", "\\Windows", "\\\\host\\share", "//host/share", ".\\proj"]) assert.ok(!H.fileClipboardProgram(a, { SystemRoot: bad }, "win32").file, bad);
  if (MAC) {
    const p = H.fileClipboardProgram(a);
    assert.strictEqual(p.file, "/usr/bin/osascript");
    assert.deepStrictEqual(p.args.slice(0, 3), ["-l", "JavaScript", "-e"]);
    assert.strictEqual(p.args.at(-1), a);
    assert.strictEqual(H.fileClipboardProgram(b).args[3], p.args[3], "the script depends on the file");
  }
  if (!WIN && !MAC) {
    assert.ok(/no graphical session/.test(H.fileClipboardProgram(a, {}, "linux").why));
    const x = H.fileClipboardProgram(b, { DISPLAY: ":0" }, "linux");
    if (x.file) {
      assert.ok(/^(?:\/usr\/bin|\/bin|\/usr\/local\/bin|\/run\/current-system\/sw\/bin)\//.test(x.file), x.file);
      assert.deepStrictEqual(x.args, ["-selection", "clipboard", "-t", "text/uri-list", "-in"]);
      assert.strictEqual(x.input.toString("utf8"), pathToFileURL(b).href + "\r\n");
      assert.ok(!x.args.join(" ").includes(b));
    }
  }
});

check("copy pdf / copy html: one call, the saved file itself (all modes and a number, any order)", () => {
  if (!fileProg.file) return "skip: no file clipboard program here (" + fileProg.why + ")";
  const s = session("modes", NASTY);
  for (const a of ["copy pdf", "clean 3 copy pdf", "pdf copy all", "clean all html copy", "copy html 2", "3 html clean copy"]) {
    const r = run(s, a);
    assert.strictEqual(r.o.decision, "block", a);
    assert.ok(fs.existsSync(r.file), `${a}: file not saved: ${r.reason}`);
    assert.strictEqual(r.calls.length, 1, `${a}: ${r.calls.length} clipboard calls`);
    const c = r.calls[0], ext = path.extname(r.file).slice(1);
    assert.ok(path.isAbsolute(c.file) && c.shell === false && c.windowsHide === true && c.killSignal === "SIGKILL" && c.timeout > 0, `${a}: unsafe call ${JSON.stringify(c)}`);
    assert.deepStrictEqual(c.stdio, ["pipe", "ignore", "ignore"]);
    assert.strictEqual(path.resolve(c.cwd), path.resolve(os.homedir()));
    const input = Buffer.from(c.input, "base64");
    if (WIN) {
      assert.strictEqual(c.clipFile, r.file, `${a}: wrong file in HANDOFF_CLIP_FILE`);
      assert.strictEqual(c.psModulePathKeys, 1);
      assert.ok(!c.args.join(" ").includes(r.file) && input.length === 0, `${a}: the path or file contents reached the command line or stdin`);
    } else if (MAC) {
      assert.strictEqual(c.args.at(-1), r.file);
      assert.ok(c.args.slice(0, -1).every((x) => !x.includes(r.file)) && input.length === 0);
    } else {
      assert.strictEqual(input.toString("utf8"), pathToFileURL(r.file).href + "\r\n");
      assert.ok(!c.args.join(" ").includes(s.out));
    }
    const what = ext === "pdf" ? "PDF" : "HTML";
    assert.ok(new RegExp(`\\nCopied the ${what} file to the clipboard \\(with (?:PowerShell|osascript|wl-copy|xclip)\\)\\.`).test(r.reason), `${a}: ${r.reason}`);
    assert.ok(/Paste it with (?:Ctrl|Cmd)\+V into a chat or an upload box to attach it\. The clipboard refers to the saved file, so keep the file until you have pasted it\.$/.test(r.reason), r.reason);
    if (/\d/.test(a)) assert.ok(/\nTasks: /.test(r.reason) && /_\dtasks?(_clean)?\.(pdf|html)$/.test(r.file), `${a}: task count missing`);
    if (/pdf/.test(a)) assert.ok(ext === "pdf" ? /PDF printed with/.test(r.reason) : /the PDF was NOT created/.test(r.reason) && /This is the HTML file, because the PDF was not created\./.test(r.reason), `${a}: ${r.reason}`);
    assert.ok(!fs.existsSync(path.join(s.proj, "PWNED")) && !fs.existsSync(path.join(os.homedir(), "PWNED")) && !fs.existsSync("PWNED"), "a name was executed");
  }
});

check("pdf falls back to HTML: the HTML file is copied and the message says so", () => {
  if (!NO_BROWSER) return "skip: browser locations are fixed system folders on this platform";
  const s = session("fallback");
  const r = run(s, "clean 3 copy pdf", { env: NO_BROWSER });
  assert.ok(/\.html$/.test(r.file), r.file);
  assert.strictEqual(r.calls.length, 1);
  assert.strictEqual(r.calls[0].clipFile, r.file);
  assert.ok(/Warning: the PDF was NOT created/.test(r.reason) && /\nCopied the HTML file to the clipboard \(with PowerShell\)\. This is the HTML file, because the PDF was not created\./.test(r.reason), r.reason);
  assert.ok(!/Copied the PDF/.test(r.reason));
});

check("a large export: only the path is handed over, never the file's contents", () => {
  if (!fileProg.file) return "skip: no file clipboard program here";
  const s = session("large");
  const r = run(s, "all copy html");
  assert.ok(fs.statSync(r.file).size > 1500000, "export not large");
  const input = Buffer.from(r.calls[0].input, "base64");
  assert.ok(input.length < 4096, `${input.length} bytes sent to the clipboard program`);
  assert.ok(!JSON.stringify(r.calls[0]).includes("lorem ipsum"), "file contents passed to the clipboard program");
});

check("text copy is unchanged: the saved text goes to the text clipboard program", () => {
  if (!textProg.file) return "skip: no clipboard program here";
  const s = session("text");
  for (const a of ["copy", "clean 3 copy", "all copy"]) {
    const r = run(s, a);
    assert.strictEqual(r.calls.length, 1);
    assert.strictEqual(r.calls[0].file, textProg.file);
    const b = Buffer.from(r.calls[0].input, "base64");
    assert.strictEqual(WIN ? b.toString("utf16le") : b.toString("utf8"), fs.readFileSync(r.file, "utf8"));
    assert.ok(/\nCopied to the clipboard \([\d,]+ characters, with (?:clip\.exe|pbcopy|wl-copy|xclip|xsel)\)\.$/.test(r.reason), r.reason);
    assert.ok(!r.calls[0].clipFile);
  }
});

check("html/pdf without copy: no clipboard program is started", () => {
  const s = session("nocopy");
  for (const a of ["html", "clean 3 html", "all html"]) {
    const r = run(s, a);
    assert.deepStrictEqual(r.calls, [], a);
    assert.ok(!/clipboard/i.test(r.reason.replace(/Warning: images are not redacted[^\n]*/, "")), r.reason);
  }
});

check("copy failure: the export is kept and the reason is given (failure, missing program, time-out, policy, missing file)", () => {
  if (!fileProg.file) return "skip: no file clipboard program here";
  const s = session("fail");
  const cases = [["fail", /exited with code 1|did not accept the file/], ["missing", /could not be run \(ENOENT\)/], ["timeout", /did not finish within 20 s/]];
  if (WIN) cases.push(["status:3", /Windows did not accept the file for the clipboard \(the clipboard may be in use by another program, or a system policy may restrict PowerShell\)/], ["status:4", /the export file was not found when it was copied/]);
  for (const [m, why] of cases) {
    const r = run(s, "clean 3 copy html", { mode: m });
    assert.ok(fs.existsSync(r.file) && fs.statSync(r.file).size > 0, `${m}: export missing`);
    assert.ok(/\nWarning: NOT copied to the clipboard: .+\. The export was saved to the file above\.$/.test(r.reason), `${m}: ${r.reason}`);
    assert.ok(why.test(r.reason), `${m}: ${r.reason}`);
    assert.ok(!/Copied the/.test(r.reason));
  }
});

check("a deleted, missing, relative, network or non-file path is refused before any program runs", () => {
  const gone = path.join(tmp, "deleted.pdf");
  fs.writeFileSync(gone, "x"); fs.unlinkSync(gone);
  assert.match(H.copyFileToClipboard(gone).why, /was not found/);
  assert.match(H.copyFileToClipboard("relative.pdf").why, /not a local absolute path/);
  assert.match(H.copyFileToClipboard(path.join(tmp, "a\0b.pdf")).why, /not a local absolute path/);
  assert.match(H.copyFileToClipboard(tmp).why, /not a regular file/);
  if (WIN) assert.match(H.copyFileToClipboard("\\\\host\\share\\x.pdf").why, /network path/);
  assert.match(H.copyFileToClipboard(undefined).why, /not a local absolute path/);
});

check("no usable program: the export is kept and the reason is given", () => {
  const s = session("noprog");
  if (WIN) {
    // An unusable SystemRoot cannot be given to Node itself; the choice is checked directly.
    assert.match(H.fileClipboardProgram("C:\\x.pdf", { SystemRoot: "D:\\NoWindowsHere" }, "win32").why, /powershell\.exe was not found/);
    return;
  }
  if (MAC) return "skip: osascript is always present on macOS";
  const r = run(s, "copy html", { env: { DISPLAY: "", WAYLAND_DISPLAY: "" } });
  assert.ok(fs.existsSync(r.file));
  assert.strictEqual(r.calls.length, 0);
  assert.ok(/Warning: NOT copied to the clipboard: no graphical session was found/.test(r.reason), r.reason);
});

check("a planted powershell.exe / osascript / xclip in the project or PATH is never used", () => {
  if (!fileProg.file) return "skip: no file clipboard program here";
  const s = session("plant");
  for (const n of WIN ? ["powershell.exe", "powershell.bat", "powershell.cmd", "pwsh.exe"] : ["osascript", "xclip", "wl-copy"]) fs.writeFileSync(path.join(s.proj, n), "planted");
  const r = run(s, "copy html", { env: { PATH: s.proj + path.delimiter + (process.env.PATH || "") } });
  assert.strictEqual(r.calls.length, 1);
  assert.ok(!r.calls[0].file.startsWith(s.proj), `planted program used: ${r.calls[0].file}`);
});

check("source: still one place starts a clipboard program; the clipboard is never read", () => {
  const src = fs.readFileSync(HANDOFF, "utf8");
  assert.strictEqual((src.match(/spawnSync\(/g) || []).length, 1);
  for (const re of [/Get-Clipboard/i, /GetFileDropList/, /GetDataObject/, /pbpaste/, /wl-paste/, /readObjects/, /dataForType/, /["']-o(?:ut)?["']/]) assert.ok(!re.test(src), `found ${re}`);
});

fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
console.log(fail ? `${fail} filecopy-test CHECK(S) FAILED` : `ALL filecopy-test CHECKS PASSED${skipped ? ` (${skipped} skipped)` : ""}`);
process.exit(fail ? 1 : 0);
