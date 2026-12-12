#!/usr/bin/env node
// Installs handoff globally for Claude Code:
//   - copies handoff.js, clean.js and media.js to <claude dir>/hooks/handoff/ (plus a small manifest
//     listing what was installed, with SHA-256 hashes)
//   - adds one UserPromptSubmit hook and one UserPromptExpansion hook (matcher "handoff")
//     to <claude dir>/settings.json, keeping every other setting and hook as it is
//   - writes <claude dir>/skills/handoff/SKILL.md so /handoff appears in the / menu
// <claude dir> is $CLAUDE_CONFIG_DIR (must be absolute) or ~/.claude.
//
// Safety rules:
//   - Files or folders named "handoff" that this installer did not create are never
//     overwritten or deleted: install/uninstall stops and says what to move.
//   - settings.json is only changed when the result differs. Before each change a
//     byte-for-byte backup (settings.json.bak-handoff-<time>) is written, and the new file
//     is written to a temporary file and renamed into place (never half-written).
//   - Uninstall removes only handoff's own hook entries and files, never whole folders.
//   - No network access, no child processes, no administrator rights.
//
//   node src/install.js              install or update
//   node src/install.js --uninstall  remove exactly what install added
"use strict";

const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");

const USAGE = "Usage: node install.js            install or update handoff\n       node install.js --uninstall  remove it";

class Refusal extends Error {}
const refuse = (msg) => {
  throw new Refusal(msg);
};

// ---- arguments ---------------------------------------------------------------------------
const args = process.argv.slice(2);
if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) {
  console.log(USAGE);
  process.exit(0);
}
if (args.length > 1 || (args.length === 1 && args[0] !== "--uninstall")) {
  console.error(`Unknown argument: ${args.join(" ")}\n${USAGE}`);
  process.exit(2);
}
const uninstall = args[0] === "--uninstall";

// ---- locations ---------------------------------------------------------------------------
const win = process.platform === "win32";
const fwd = (p) => (win ? p.replace(/\\/g, "/") : p);
const same = (a, b) => (win ? a.toLowerCase() === b.toLowerCase() : a === b);

function configDir() {
  const raw = process.env.CLAUDE_CONFIG_DIR;
  if (raw === undefined || raw.trim() === "") return path.join(os.homedir(), ".claude");
  if (!path.isAbsolute(raw.trim())) refuse(`CLAUDE_CONFIG_DIR must be an absolute path (got "${raw}").`);
  return path.resolve(raw.trim());
}

const SIGNATURE = {
  // Earlier versions' skill text (1.0.0 / 1.0.1).
  "SKILL.md#old": "The /handoff hook did not run, so nothing was exported.",
  "handoff.js": "/handoff — deterministic transcript exporter for Claude Code",
  "clean.js": "/handoff clean — compact export",
  "media.js": "/handoff html and /handoff pdf — multimedia exports",
  "SKILL.md": "the /handoff hook did not handle this message",
};
const MANIFEST = ".handoff-manifest.json";

function main() {
  const claudeDir = configDir();
  const hookDir = path.join(claudeDir, "hooks", "handoff");
  const skillDir = path.join(claudeDir, "skills", "handoff");
  const target = path.join(hookDir, "handoff.js");
  const settingsLink = path.join(claudeDir, "settings.json");

  // Exec form: Claude Code starts node directly with the script as an argument, so no shell
  // parses the paths (no quoting, no Git Bash / PowerShell differences).
  const node = stableNodePath();
  for (const p of [node, target]) if (/[\r\n\0]/.test(p)) refuse(`Cannot install: the path "${p}" contains a line break.`);
  const hook = { type: "command", command: fwd(node), args: [fwd(target)], timeout: 60 };
  // On the /handoff command itself, a hook that cannot start or times out blocks the
  // command instead of letting it reach the model. Not on UserPromptSubmit: a broken node
  // there would block every prompt.
  const expansionHook = { ...hook, onFailure: "block" };

  // ---- ownership checks (before anything is changed) ------------------------------------
  const ownFiles = [
    { dir: hookDir, name: "handoff.js" },
    { dir: hookDir, name: "clean.js" },
    { dir: hookDir, name: "media.js" },
    { dir: hookDir, name: MANIFEST },
    { dir: skillDir, name: "SKILL.md" },
  ];
  // Hashes of the files this package ships: a file with one of these, or with the hash the
  // manifest recorded at install time, is handoff's own unchanged file.
  const shipped = {
    "hooks/handoff/handoff.js": sha256(fs.readFileSync(path.join(__dirname, "handoff.js"))),
    "hooks/handoff/clean.js": sha256(fs.readFileSync(path.join(__dirname, "clean.js"))),
    "hooks/handoff/media.js": sha256(fs.readFileSync(path.join(__dirname, "media.js"))),
    "skills/handoff/SKILL.md": sha256(Buffer.from(skillText(), "utf8")),
  };
  const recorded = readManifest(path.join(hookDir, MANIFEST));
  const own = { hookDir, skillDir, shipped, recorded };
  if (!uninstall) {
    checkOwnership(hookDir, ["handoff.js", "clean.js", "media.js", MANIFEST], own);
    checkOwnership(skillDir, ["SKILL.md"], own);
  }
  for (const d of [hookDir, skillDir]) removeStaleTemps(d);
  const hooksParentExisted = fs.existsSync(path.dirname(hookDir));

  // ---- settings ---------------------------------------------------------------------------
  const settingsFile = resolveSettings(settingsLink);
  const original = fs.existsSync(settingsFile) ? fs.readFileSync(settingsFile) : null;
  let settings = {};
  if (original) settings = parseSettings(original, settingsFile);
  validateShape(settings, settingsFile);
  const before = JSON.stringify(settings);

  let stripped = 0;
  const strip = (event) => {
    const groups = settings.hooks && settings.hooks[event];
    if (!Array.isArray(groups)) return;
    const mine = fwd(target);
    const emptied = new Set();
    for (const g of groups) {
      if (!Array.isArray(g.hooks)) continue;
      const n = g.hooks.length;
      g.hooks = g.hooks.filter((h) => !isOurHook(h, mine));
      stripped += n - g.hooks.length;
      if (n && !g.hooks.length) emptied.add(g); // only groups that held nothing but handoff's entry
    }
    settings.hooks[event] = groups.filter((g) => !emptied.has(g));
    if (!settings.hooks[event].length && emptied.size) delete settings.hooks[event];
  };
  strip("UserPromptSubmit");
  strip("UserPromptExpansion");

  if (uninstall) {
    if (stripped && settings.hooks && !Object.keys(settings.hooks).length) delete settings.hooks;
    const changed = commitSettings(settingsFile, original, settings, before);
    // Settings first, so a failure never leaves a hook pointing at deleted files.
    // Only handoff's own files; a linked folder or anything else in it is left alone.
    let removed = 0;
    const kept = [];
    for (const f of ownFiles) {
      const ds = lstatOrNull(f.dir);
      if (!ds || ds.isSymbolicLink() || !ds.isDirectory()) continue;
      const p = path.join(f.dir, f.name);
      if (isOurFile(p, f.name, own)) removed += removeIfPresent(p);
    }
    // Only handoff's own two folders, and only when nothing else is left in them.
    for (const d of [hookDir, skillDir]) {
      const ds = lstatOrNull(d);
      if (!ds || !ds.isDirectory() || ds.isSymbolicLink()) continue;
      removeDirIfEmpty(d);
      if (fs.existsSync(d)) for (const e of fs.readdirSync(d)) kept.push(path.join(d, e));
    }
    console.log(changed || removed ? "Removed handoff." : "handoff is not installed; nothing to remove.");
    if (kept.length) console.log(`Left in place (not handoff's, or changed since it was installed): ${kept.join(", ")}`);
    return;
  }

  settings.hooks = settings.hooks || {};
  (settings.hooks.UserPromptSubmit = settings.hooks.UserPromptSubmit || []).push({ hooks: [{ ...hook }] });
  (settings.hooks.UserPromptExpansion = settings.hooks.UserPromptExpansion || []).push({ matcher: "handoff", hooks: [{ ...expansionHook }] });

  // Scripts, then settings, then the skill: if anything fails part-way, /handoff is never
  // registered without the scripts it runs.
  const fresh = !fs.existsSync(target);
  fs.mkdirSync(hookDir, { recursive: true });
  // Before any script is replaced, the manifest records both the installed and the new hashes,
  // so a run that fails part-way leaves files that any later version still recognises.
  const writeManifest = (files) =>
    replaceFile(path.join(hookDir, MANIFEST), Buffer.from(JSON.stringify({ name: "handoff", version: version(), files }, null, 2) + "\n"));
  const both = {};
  for (const k of Object.keys(shipped)) both[k] = [...new Set([...[].concat(recorded[k] || []), shipped[k]])];
  writeManifest(both);
  const hashes = {};
  for (const f of ["handoff.js", "clean.js", "media.js"]) {
    const data = fs.readFileSync(path.join(__dirname, f));
    replaceFile(path.join(hookDir, f), data);
    hashes[`hooks/handoff/${f}`] = sha256(data);
  }
  try {
    commitSettings(settingsFile, original, settings, before);
  } catch (err) {
    if (fresh) for (const f of ownFiles) removeIfPresent(path.join(f.dir, f.name));
    if (fresh) removeDirIfEmpty(hookDir);
    if (fresh && !hooksParentExisted) removeDirIfEmpty(path.dirname(hookDir));
    throw err;
  }
  fs.mkdirSync(skillDir, { recursive: true });
  const skill = Buffer.from(skillText(), "utf8");
  replaceFile(path.join(skillDir, "SKILL.md"), skill);
  hashes["skills/handoff/SKILL.md"] = sha256(skill);
  writeManifest(hashes);

  console.log(
    `Installed handoff ${version()} -> ${hookDir}\n` +
      `Hook: ${hook.command} ${hook.args[0]}\n` +
      "Type /handoff in Claude Code (Claude Code 2.1.299 or later)."
  );
}

// ---- helpers ---------------------------------------------------------------------------------

// A hook entry handoff wrote: exec form (args) in this version, a shell command string in
// 1.0.0/1.0.1. Matched on the exact installed script path.
function isOurHook(h, mine) {
  if (!h || typeof h !== "object" || typeof h.command !== "string") return false;
  const eq = (a, b) => fwd(a).toLowerCase() === b.toLowerCase();
  // 1.0.2+: exec form, the script is the only argument.
  if (Array.isArray(h.args)) return h.args.length === 1 && typeof h.args[0] === "string" && eq(h.args[0], mine);
  // 1.0.0/1.0.1: "node" "script" or & "node" "script" (PowerShell), script last and quoted.
  const m = /^(?:&\s*)?"[^"]+"\s+"([^"]+)"\s*$/.exec(h.command.trim());
  return !!m && eq(m[1], mine);
}

// process.execPath has symlinks resolved, which on macOS/Linux is often a versioned folder
// (Homebrew Cellar, nvm) that disappears on upgrade. Prefer the "node" on PATH that leads to
// this same binary. Only paths are compared; nothing is run.
function stableNodePath() {
  const exe = process.execPath;
  if (win) return exe;
  let real;
  try { real = fs.realpathSync(exe); } catch { return exe; }
  for (const d of String(process.env.PATH || "").split(path.delimiter)) {
    if (!path.isAbsolute(d)) continue;
    const c = path.join(d, "node");
    try { if (fs.realpathSync(c) === real) return c; } catch {}
  }
  return exe;
}

function lstatOrNull(p) {
  try {
    return fs.lstatSync(p);
  } catch {
    return null;
  }
}

// A folder named "handoff" may belong to the user (their own skill or hook). Only files
// handoff wrote itself are ever replaced or removed; anything else stops the installer.
function checkOwnership(dir, names, own) {
  const st = lstatOrNull(dir);
  if (!st) return;
  const where = dir.replace(os.homedir(), "~");
  if (st.isSymbolicLink() || !st.isDirectory())
    refuse(`${where} is a link or not a folder, so it was not created by handoff. Move it away, then run again.`);
  const foreign = [];
  for (const e of fs.readdirSync(dir)) {
    const p = path.join(dir, e);
    if (STALE_TEMP.test(e)) continue; // left by an interrupted earlier run; removed below
    if (!names.some((n) => same(n, e))) foreign.push(e);
    else if (!isOurFile(p, e, own)) foreign.push(`${e} (not handoff's, or changed since it was installed)`);
  }
  if (foreign.length)
    refuse(`${where} contains files handoff did not create: ${foreign.join(", ")}. Nothing was changed. Move them (or rename the folder), then run again.`);
}

// Temp files handoff's own atomic writes leave behind if a run is interrupted.
const STALE_TEMP = /^(?:handoff\.js|clean\.js|media\.js|SKILL\.md|\.handoff-manifest\.json)\.handoff-tmp-\d+-[0-9a-f]{8}$/;
function removeStaleTemps(dir) {
  const st = lstatOrNull(dir);
  if (!st || !st.isDirectory() || st.isSymbolicLink()) return;
  for (const e of fs.readdirSync(dir)) if (STALE_TEMP.test(e) && (lstatOrNull(path.join(dir, e)) || { isFile: () => false }).isFile()) removeIfPresent(path.join(dir, e));
}

function readManifest(p) {
  try {
    const m = JSON.parse(fs.readFileSync(p, "utf8"));
    if (!m || m.name !== "handoff" || !m.files || typeof m.files !== "object") return {};
    const out = {};
    for (const [k, v] of Object.entries(m.files)) {
      const list = [].concat(v).filter((h) => typeof h === "string" && /^[0-9a-f]{64}$/.test(h));
      if (list.length) out[k] = list;
    }
    return out;
  } catch {
    return {};
  }
}

// handoff's own file: it carries handoff's signature line and, when the manifest recorded a
// hash for it, it is unchanged (the recorded hash or the one this version ships). A file the
// user edited is never overwritten or deleted.
function isOurFile(p, name, own) {
  const st = lstatOrNull(p);
  if (!st || !st.isFile()) return false;
  if (name === MANIFEST) {
    try {
      return JSON.parse(fs.readFileSync(p, "utf8")).name === "handoff";
    } catch {
      return false;
    }
  }
  const sigs = [SIGNATURE[name], SIGNATURE[name + "#old"]].filter(Boolean);
  if (!sigs.length || st.size >= 1024 * 1024) return false;
  const data = fs.readFileSync(p);
  if (!sigs.some((s) => data.toString("utf8").includes(s))) return false;
  if (!own) return true;
  const key = (path.dirname(p) === own.skillDir ? "skills/handoff/" : "hooks/handoff/") + name;
  if (!own.recorded[key]) return true; // installed by 1.0.0/1.0.1 (no manifest): signature only
  const h = sha256(data);
  return [].concat(own.recorded[key]).includes(h) || h === own.shipped[key];
}

// settings.json may be a link (dotfiles managers): change the file it points to, keep the link.
function resolveSettings(link) {
  const st = lstatOrNull(link);
  if (st && st.isSymbolicLink()) {
    try {
      return fs.realpathSync(link);
    } catch {
      refuse(`${link} is a broken link. Fix it, then run again.`);
    }
  }
  return link;
}

function parseSettings(buf, file) {
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    refuse(`Not changing ${file}: it is not valid UTF-8 text. Re-save it as UTF-8, then run again.`);
  }
  try {
    return JSON.parse(text.replace(/^﻿/, ""));
  } catch (err) {
    refuse(`Not changing ${file}: it is not valid JSON (${err.message}). Fix it, then run again.`);
  }
}

function validateShape(s, file) {
  const obj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
  const bad = (what) => refuse(`Not changing ${file}: ${what}. Fix it, then run again.`);
  if (!obj(s)) bad("the top level is not a JSON object");
  if (s.hooks === undefined) return;
  if (!obj(s.hooks)) bad('"hooks" is not an object');
  for (const ev of ["UserPromptSubmit", "UserPromptExpansion"]) {
    const groups = s.hooks[ev];
    if (groups === undefined) continue;
    if (!Array.isArray(groups)) bad(`"hooks.${ev}" is not a list`);
    for (const g of groups) {
      if (!obj(g)) bad(`"hooks.${ev}" contains an entry that is not an object`);
      if (g.hooks !== undefined && !Array.isArray(g.hooks)) bad(`"hooks.${ev}[].hooks" is not a list`);
    }
  }
}

// Writes settings only if they changed: byte-exact backup first, then temp file + rename.
// Returns true if the file was changed.
function commitSettings(file, original, settings, before) {
  const unchanged = JSON.stringify(settings) === before;
  if (unchanged && original !== null) return false;
  if (unchanged && original === null && uninstall) return false; // never create one on uninstall
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const staleTmp = new RegExp("^" + path.basename(file).replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\.handoff-tmp-\\d+-[0-9a-f]{8}$");
  for (const e of fs.readdirSync(dir)) if (staleTmp.test(e)) removeIfPresent(path.join(dir, e)); // stale, from an interrupted run
  const mode = original !== null ? fs.statSync(file).mode & 0o777 : undefined;
  if (original !== null) {
    const backup = `${file}.bak-handoff-${new Date().toISOString().replace(/[:.]/g, "-")}`;
    fs.copyFileSync(file, backup, fs.constants.COPYFILE_EXCL);
    if (mode !== undefined && !win) fs.chmodSync(backup, mode);
    console.log(`Backed up settings to ${backup}`);
  }
  const tmp = `${file}.handoff-tmp-${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(settings, null, 2) + "\n", { encoding: "utf8", flag: "wx", mode: mode === undefined ? 0o600 : mode });
    if (mode !== undefined && !win) fs.chmodSync(tmp, mode);
    // Another program (or Claude Code) saved the file meanwhile: stop rather than lose that.
    const now = fs.existsSync(file) ? fs.readFileSync(file) : null;
    if ((now === null) !== (original === null) || (now && !now.equals(original)))
      refuse(`${file} changed while handoff was installing. Nothing was changed; run again.`);
    fs.renameSync(tmp, file);
  } catch (err) {
    removeIfPresent(tmp);
    if (err instanceof Refusal) throw err;
    refuse(`Could not write ${file} (${err.code || err.message}). It was left unchanged.`);
  }
  return true;
}

// Replace a file atomically (temp file + rename): links at the name are replaced, never
// written through.
function replaceFile(file, data) {
  const tmp = `${file}.handoff-tmp-${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
  try {
    fs.writeFileSync(tmp, data, { flag: "wx" });
    fs.renameSync(tmp, file);
  } catch (err) {
    removeIfPresent(tmp);
    throw err;
  }
}

function removeIfPresent(p) {
  try {
    fs.unlinkSync(p);
    return 1;
  } catch {
    return 0;
  }
}

function removeDirIfEmpty(d) {
  try {
    fs.rmdirSync(d); // fails (and is ignored) unless empty
  } catch {}
}

function sha256(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function version() {
  try {
    return require(path.join(__dirname, "..", "package.json")).version;
  } catch {
    return "unknown";
  }
}

function skillText() {
  // A skill named "handoff" makes /handoff a known command (listed in the / menu). The hook
  // intercepts it before expansion; the body only reaches a model if the hook did not run
  // (hooks disabled by settings or policy, --bare/--safe-mode, untrusted folder, not installed).
  return [
    "---",
    "name: handoff",
    'description: Export this session\'s transcript to a .txt file in "Claude Handoffs" on the Desktop. /handoff = latest task, full; /handoff all = whole session, full; /handoff clean = latest task, compact (prompts, assistant text, subagent reports, file inventory, report/status files); /handoff clean all = whole session, compact. Add a number for the latest N tasks (e.g. /handoff 3, /handoff clean 5 pdf). Add html / pdf (e.g. /handoff clean pdf) to export one file with the session\'s images instead, and copy to also copy the export to the clipboard: the text, or with html / pdf the file itself, ready to paste as an attachment (e.g. /handoff clean 3 copy pdf). Runs locally through a hook; no model request.',
    'argument-hint: "[clean] [all | N] [copy] [html | pdf]"',
    "disable-model-invocation: true",
    "---",
    "",
    "Nothing was exported or copied: the /handoff hook did not handle this message. Tell the user that in one sentence, without guessing why (hooks can be disabled, blocked by policy or not installed), then carry on with anything else the message asked for. Do not try to produce the export yourself.",
    "",
  ].join("\n");
}

try {
  main();
} catch (err) {
  console.error(err instanceof Refusal ? err.message : `handoff installer failed: ${err && err.message}`);
  process.exit(1);
}
