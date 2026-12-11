#!/usr/bin/env node
// Tests for `/handoff ... copy` (v1.1.0). The clipboard program is never really run: the
// clip-capture.js preload records each call instead, so these tests never touch the real
// clipboard. Everything runs in temporary folders with synthetic transcripts.
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const assert = require("assert");
const { spawnSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
const HANDOFF = path.join(ROOT, "src", "handoff.js");
const CAPTURE = path.join(__dirname, "fixtures", "clip-capture.js");
const TRAP = path.join(__dirname, "fixtures", "trap.js");
const H = require(HANDOFF);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "handoff-clip-"));
const WIN = process.platform === "win32";

let fail = 0, skipped = 0;
const check = (name, fn) => {
  try {
    const r = fn();
    if (r === "skip") { skipped++; console.log(`SKIP  ${name}`); } else console.log(`PASS  ${name}`);
  } catch (err) {
    fail++;
    console.log(`FAIL  ${name}: ${err.message}`);
  }
};

// A synthetic session: Unicode, shell-looking text, a fake secret and ~1.5 MB of text.
function session(name) {
  const base = fs.mkdtempSync(path.join(tmp, name + "-"));
  const proj = path.join(base, "proj"), out = path.join(base, "out");
  fs.mkdirSync(proj); fs.mkdirSync(out); fs.mkdirSync(path.join(proj, ".git"));
  const tr = path.join(base, "s.jsonl");
  let n = 0;
  const e = (o) => JSON.stringify({ cwd: proj, timestamp: `2026-01-01T00:00:${String(n++).padStart(2, "0")}.000Z`, ...o });
  fs.writeFileSync(tr, [
    e({ type: "user", message: { role: "user", content: "earlier task" }, origin: { kind: "human" } }),
    e({ type: "assistant", message: { model: "m", content: [{ type: "text", text: "earlier answer" }] } }),
    e({ type: "user", message: { role: "user", content: "Ünïcödé 日本語 🙂 $(touch PWNED) `touch PWNED` %COMSPEC% & | ; <> \"q\" 'q'" }, origin: { kind: "human" } }),
    e({ type: "assistant", message: { model: "m", content: [{ type: "text", text: "line one\n\tindented\r\nCRLF line\n" + "lorem ipsum ".repeat(130000) + "\npassword=Hunter2FakePw\nEND-OF-TEXT" }] } }),
  ].join("\n") + "\n");
  return { base, proj, out, tr };
}

// Environment names are case-insensitive on Windows: drop every spelling before overriding.
const withoutVars = (env, names) => Object.fromEntries(Object.entries(env).filter(([k]) => !names.some((n) => n.toLowerCase() === k.toLowerCase())));

// Runs the hook as Claude Code does, with the capture preload (or the trap).
function run(s, prompt, opts = {}) {
  const log = path.join(s.base, `clip-${Math.random().toString(16).slice(2)}.log`);
  const pre = opts.trap ? ["--require", TRAP] : ["--require", CAPTURE];
  const input = opts.expansion
    ? { hook_event_name: "UserPromptExpansion", command_name: "handoff", command_args: prompt.replace(/^\/handoff\s*/, ""), transcript_path: s.tr, cwd: s.proj }
    : { hook_event_name: "UserPromptSubmit", prompt, transcript_path: s.tr, cwd: s.proj };
  const r = spawnSync(process.execPath, [...pre, HANDOFF], {
    input: JSON.stringify(input), encoding: "utf8", cwd: s.proj,
    env: { ...withoutVars(process.env, Object.keys(opts.env || {})), HANDOFF_OUT_DIR: s.out, HANDOFF_CLIP_LOG: log, HANDOFF_TRAP_LOG: log, HANDOFF_CLIP_MODE: opts.mode || "ok", ...(opts.env || {}) },
  });
  const o = JSON.parse(r.stdout);
  const file = o.reason.split("\n")[0];
  const calls = fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  return { o, file, text: fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "", calls, raw: r };
}

// Whether this machine has a clipboard program handoff would use (the capture preload
// stands in for running it).
const prog = H.clipboardProgram();
const decode = (c) => {
  const b = Buffer.from(c.input, "base64");
  return /clip\.exe$/i.test(c.file) ? b.toString("utf16le") : b.toString("utf8");
};

check("parser: copy is accepted once, in any order, with every mode", () => {
  const m = (a) => H.detectMode({ hook_event_name: "UserPromptExpansion", command_name: "handoff", command_args: a });
  assert.deepStrictEqual(m("copy"), { all: false, clean: false, copy: true });
  assert.deepStrictEqual(m("clean copy"), { all: false, clean: true, copy: true });
  assert.deepStrictEqual(m("all copy"), { all: true, clean: false, copy: true });
  assert.deepStrictEqual(m("copy all clean"), { all: true, clean: true, copy: true });
  assert.deepStrictEqual(m(""), { all: false, clean: false, copy: false });
  for (const bad of ["copy copy", "copyall", "copy please", "--copy", "paste"]) assert.strictEqual(m(bad), "usage", bad);
  assert.deepStrictEqual(H.detectMode({ hook_event_name: "UserPromptSubmit", prompt: "/handoff clean all copy" }), { all: true, clean: true, copy: true });
  assert.strictEqual(H.detectMode({ hook_event_name: "UserPromptSubmit", prompt: "please /handoff copy" }), null);
});

check("default: no clipboard program is ever started without copy (all four modes)", () => {
  const s = session("nocopy");
  for (const mode of ["/handoff", "/handoff all", "/handoff clean", "/handoff clean all"]) {
    const r = run(s, mode, { trap: true });
    assert.ok(r.text, `${mode}: no export`);
    assert.deepStrictEqual(r.calls, [], `${mode}: a process was started: ${JSON.stringify(r.calls)}`);
    assert.ok(!/clipboard/i.test(r.o.reason), `${mode}: clipboard mentioned`);
  }
});

check("copy: the saved file's exact text goes to stdin of one trusted program (all four modes, both events)", () => {
  if (!prog.file) return "skip";
  const s = session("copy");
  for (const expansion of [false, true]) {
    for (const mode of ["/handoff copy", "/handoff all copy", "/handoff clean copy", "/handoff clean all copy"]) {
      const r = run(s, mode, { expansion });
      assert.strictEqual(r.o.decision, "block");
      assert.ok(fs.existsSync(r.file), `${mode}: file not saved`);
      assert.strictEqual(r.calls.length, 1, `${mode}: ${r.calls.length} calls`);
      const c = r.calls[0];
      assert.strictEqual(decode(c), r.text, `${mode}: clipboard text differs from the saved file`);
      assert.ok(r.text.includes("Ünïcödé 日本語 🙂") && r.text.includes("END-OF-TEXT") && r.text.length > 1500000, `${mode}: export incomplete`);
      assert.ok(!decode(c).includes("Hunter2FakePw"), `${mode}: unredacted secret copied`);
      assert.ok(path.isAbsolute(c.file), "program not run by absolute path");
      assert.strictEqual(c.file, prog.file);
      assert.ok(c.shell === false, "shell used");
      assert.deepStrictEqual(c.stdio, ["pipe", "ignore", "ignore"]);
      assert.strictEqual(path.resolve(c.cwd), path.resolve(os.homedir()), "working folder is not the home folder");
      assert.ok(c.timeout > 0 && c.windowsHide === true);
      assert.strictEqual(c.killSignal, "SIGKILL");
      assert.ok(!JSON.stringify(c.args).includes("lorem") && c.args.every((a) => a.length < 40), "export text in arguments");
      if (/pbcopy$/.test(c.file)) assert.strictEqual(c.lang, "en_US.UTF-8");
      if (/clip\.exe$/i.test(c.file)) assert.notStrictEqual(Buffer.from(c.input, "base64").readUInt16LE(0), 0xfeff, "BOM sent to clip.exe");
      assert.ok(/\nCopied to the clipboard \([\d,]+ characters, with (?:clip\.exe|pbcopy|wl-copy|xclip|xsel)\)\.$/.test(r.o.reason), r.o.reason);
      assert.ok(!fs.existsSync(path.join(s.proj, "PWNED")) && !fs.existsSync(path.join(os.homedir(), "PWNED")), "export text was executed");
    }
  }
});

check("copy failure: the file is kept and an accurate warning is shown", () => {
  if (!prog.file) return "skip";
  const s = session("fail");
  for (const [mode, why] of [["fail", /exited with code 1/], ["missing", /could not be run \(ENOENT\)/], ["timeout", /did not finish within 20 s/]]) {
    const r = run(s, "/handoff clean copy", { mode });
    assert.strictEqual(r.o.decision, "block");
    assert.ok(fs.existsSync(r.file) && r.text.includes("END-OF-TEXT"), `${mode}: file missing`);
    assert.ok(/\nWarning: NOT copied to the clipboard: .+\. The export was saved to the file above\.$/.test(r.o.reason), r.o.reason);
    assert.ok(why.test(r.o.reason), `${mode}: ${r.o.reason}`);
    assert.ok(!/Copied to the clipboard/.test(r.o.reason));
  }
});

check("copy with no clipboard program: file kept, warning explains why, nothing run", () => {
  const s = session("noprog");
  // Linux without a graphical session. (Windows and macOS always have their program; the
  // refusal of an unusable SystemRoot is covered by the program-choice check, because Node
  // itself cannot start with one.)
  if (process.platform !== "linux") return "skip";
  const env = { DISPLAY: "", WAYLAND_DISPLAY: "" };
  const r = run(s, "/handoff copy", { env });
  assert.ok(fs.existsSync(r.file));
  assert.strictEqual(r.calls.length, 0, `clipboard program started: ${r.calls.map((c) => c.file).join(", ")}`);
  assert.ok(/Warning: NOT copied to the clipboard: (?:the Windows folder \(SystemRoot\) is not a local absolute path|no graphical session was found)/.test(r.o.reason), r.o.reason);
});

check("program choice: absolute system paths only; a planted program in the project or PATH is never used", () => {
  // Windows: always %SystemRoot%\System32\clip.exe; relative or network SystemRoot refused.
  const w = H.clipboardProgram({ SystemRoot: "C:\\Windows" }, "win32");
  if (WIN) assert.strictEqual(w.file.toLowerCase(), "c:\\windows\\system32\\clip.exe");
  for (const bad of ["Windows", "\\Windows", "\\\\?\\C:\\Windows", "\\\\host\\share", "//host/share", ".\\proj"]) assert.ok(!H.clipboardProgram({ SystemRoot: bad }, "win32").file, bad);
  // Linux: no graphical session, nothing chosen; otherwise only CLIP_DIRS.
  assert.ok(/no graphical session/.test(H.clipboardProgram({}, "linux").why));
  const l = H.clipboardProgram({ DISPLAY: ":0", WAYLAND_DISPLAY: "wayland-0" }, "linux");
  if (l.file) assert.ok(/^(?:\/usr\/bin|\/bin|\/usr\/local\/bin|\/run\/current-system\/sw\/bin|\/nix\/store)\//.test(l.file), l.file);
  // A fake clipboard program planted in the project and put first on PATH is not run.
  if (!prog.file) return;
  const s = session("plant");
  const names = WIN ? ["clip.exe", "clip.bat", "clip.cmd"] : ["pbcopy", "xclip", "xsel", "wl-copy"];
  for (const n of names) fs.writeFileSync(path.join(s.proj, n), "planted");
  const r = run(s, "/handoff copy", { env: { PATH: s.proj + path.delimiter + (process.env.PATH || "") } });
  assert.strictEqual(r.calls.length, 1);
  assert.ok(!r.calls[0].file.startsWith(s.proj), `planted program used: ${r.calls[0].file}`);
});

check("the clipboard is never read: no paste command or clipboard-read API in the source", () => {
  const src = fs.readFileSync(HANDOFF, "utf8") + fs.readFileSync(path.join(ROOT, "src", "clean.js"), "utf8");
  for (const re of [/pbpaste/, /wl-paste/, /Get-Clipboard/i, /GetClipboardData/i, /["']-o(?:ut)?["']/, /--output/, /xsel[^\n]*--output/, /-selection[^\n]*-out\b/])
    assert.ok(!re.test(src), `found ${re}`);
  // Only one place starts the clipboard program, with shell disabled.
  assert.strictEqual((src.match(/spawnSync\(/g) || []).length, 1);
  assert.ok(/shell: false/.test(src));
});

check("copy runs after the file is written; a failed export copies nothing", () => {
  const s = session("order");
  const log = path.join(s.base, "x.log");
  const r = spawnSync(process.execPath, ["--require", CAPTURE, HANDOFF], {
    input: JSON.stringify({ hook_event_name: "UserPromptSubmit", prompt: "/handoff copy", transcript_path: path.join(s.base, "missing.jsonl"), cwd: s.proj }),
    encoding: "utf8", env: { ...process.env, HANDOFF_OUT_DIR: s.out, HANDOFF_CLIP_LOG: log },
  });
  const o = JSON.parse(r.stdout);
  assert.strictEqual(o.decision, "block");
  assert.ok(/\/handoff failed/.test(o.reason));
  assert.ok(!fs.existsSync(log), "clipboard program started for a failed export");
});

check("usage message mentions copy; a typo is still blocked without exporting", () => {
  const s = session("usage");
  const r = run(s, "/handoff copyy", { trap: true });
  assert.ok(/Add copy to any of these/.test(r.o.reason), r.o.reason);
  assert.deepStrictEqual(fs.readdirSync(s.out), []);
  assert.deepStrictEqual(r.calls, []);
});

// Optional (CI runs it; locally only when asked): copies a synthetic export to the REAL clipboard and checks it by
// reading back only what was just written. Overwrites your clipboard.
check("real clipboard round trip (HANDOFF_TEST_REAL_CLIPBOARD=1 only)", () => {
  if (process.env.HANDOFF_TEST_REAL_CLIPBOARD !== "1") return "skip";
  const text = "handoff clipboard test Ünïcödé 日本語 🙂\nline two\r\nCRLF line\rlone CR\n" + "x".repeat(2 * 1024 * 1024) + "\nEND";
  const c = H.copyToClipboard(text);
  assert.ok(c.ok, c.why);
  const read = WIN
    ? spawnSync("powershell.exe", ["-NoProfile", "-Command", "[Console]::OutputEncoding=[Text.Encoding]::UTF8; [Console]::Out.Write((Get-Clipboard -Raw))"], { encoding: "utf8", maxBuffer: 64e6 }).stdout
    : process.platform === "darwin"
      ? spawnSync("/usr/bin/pbpaste", [], { encoding: "utf8", maxBuffer: 64e6, env: { ...process.env, LC_ALL: "en_US.UTF-8" } }).stdout
      : spawnSync("xclip", ["-selection", "clipboard", "-out"], { encoding: "utf8", maxBuffer: 64e6 }).stdout || null; // test-only read-back
  if (read === null) return "skip";
  // clip.exe stores every line break (LF, CR or CRLF) as one CRLF.
  assert.strictEqual(read, WIN ? text.replace(/\r\n|\r|\n/g, "\r\n") : text);
});

console.log(fail ? `${fail} CLIPBOARD CHECK(S) FAILED  (fixtures kept at ${tmp})` : `ALL clipboard-test CHECKS PASSED${skipped ? ` (${skipped} skipped)` : ""}`);
if (!fail) fs.rmSync(tmp, { recursive: true, force: true });
process.exitCode = fail ? 1 : 0;
