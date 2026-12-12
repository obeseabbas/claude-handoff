// Test preload: intercepts child_process.spawnSync calls to a clipboard program (clip.exe,
// pbcopy, wl-copy, xclip, xsel, and for file copies powershell.exe and osascript) so tests never touch the real clipboard. Each call is
// appended to $HANDOFF_CLIP_LOG as one JSON line (program, arguments, options, the bytes sent
// on stdin as base64). $HANDOFF_CLIP_MODE picks the simulated result: ok (default), fail
// (exit code 1), missing (ENOENT), timeout (ETIMEDOUT) or status:N (exit code N).
"use strict";
const cp = require("child_process");
const fs = require("fs");
const path = require("path");
const CLIP = /^(?:clip\.exe|pbcopy|wl-copy|xclip|xsel|powershell\.exe|osascript)$/i;
const orig = cp.spawnSync;
cp.spawnSync = function (file, args, opts) {
  if (!CLIP.test(path.basename(String(file)))) return orig.apply(this, arguments);
  const o = opts || {};
  const input = Buffer.isBuffer(o.input) ? o.input : Buffer.from(String(o.input || ""), "utf8");
  fs.appendFileSync(process.env.HANDOFF_CLIP_LOG, JSON.stringify({
    file: String(file), args, shell: o.shell, stdio: o.stdio, cwd: o.cwd, timeout: o.timeout,
    windowsHide: o.windowsHide, killSignal: o.killSignal, lang: o.env && o.env.LC_ALL, input: input.toString("base64"),
    clipFile: o.env && o.env.HANDOFF_CLIP_FILE, psModulePath: o.env && o.env.PSModulePath,
    psModulePathKeys: o.env ? Object.keys(o.env).filter((k) => /^psmodulepath$/i.test(k)).length : 0, envGiven: !!o.env,
  }) + "\n");
  const mode = process.env.HANDOFF_CLIP_MODE || "ok";
  if (/^status:\d+$/.test(mode)) return { status: Number(mode.slice(7)), signal: null, output: [], pid: 1 };
  if (mode === "fail") return { status: 1, signal: null, output: [], pid: 1 };
  if (mode === "missing") return { status: null, signal: null, error: Object.assign(new Error("spawnSync ENOENT"), { code: "ENOENT" }) };
  if (mode === "timeout") return { status: null, signal: "SIGTERM", error: Object.assign(new Error("spawnSync ETIMEDOUT"), { code: "ETIMEDOUT" }) };
  return { status: 0, signal: null, output: [], pid: 1 };
};
