#!/usr/bin/env node
// Installs handoff globally for Claude Code:
//   - copies handoff.js and clean.js to <claude dir>/hooks/handoff/
//   - adds one UserPromptSubmit hook and one UserPromptExpansion hook (matcher "handoff")
//     to <claude dir>/settings.json, keeping every other setting and hook as it is
//   - writes <claude dir>/skills/handoff/SKILL.md so /handoff appears in the / menu
// <claude dir> is $CLAUDE_CONFIG_DIR or ~/.claude. A timestamped settings backup is written
// whenever the settings differ from the newest backup. Re-running is safe (idempotent).
//
//   node src/install.js              install or update
//   node src/install.js --uninstall  remove exactly what install added
"use strict";

const fs = require("fs");
const path = require("path");
const os = require("os");

const claudeDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude");
const hookDir = path.join(claudeDir, "hooks", "handoff");
const target = path.join(hookDir, "handoff.js");
const settingsPath = path.join(claudeDir, "settings.json");
const skillDir = path.join(claudeDir, "skills", "handoff");
const MARK = "hooks/handoff/handoff.js";
const uninstall = process.argv.includes("--uninstall");

const fwd = (p) => p.replace(/\\/g, "/");

// Claude Code runs command hooks with Git Bash on Windows when it is installed, and with
// PowerShell otherwise. PowerShell needs the call operator (&) to run a quoted path.
function gitBashPresent() {
  if (process.env.CLAUDE_CODE_GIT_BASH_PATH && fs.existsSync(process.env.CLAUDE_CODE_GIT_BASH_PATH)) return true;
  const roots = [process.env.ProgramFiles, process.env["ProgramFiles(x86)"], process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "Programs")];
  return roots.filter(Boolean).some((r) => fs.existsSync(path.join(r, "Git", "bin", "bash.exe")));
}
const usePowerShell = process.platform === "win32" && !gitBashPresent();
const hook = usePowerShell
  ? { type: "command", command: `& "${fwd(process.execPath)}" "${fwd(target)}"`, shell: "powershell", timeout: 60 }
  : { type: "command", command: `"${fwd(process.execPath)}" "${fwd(target)}"`, timeout: 60 };

fs.mkdirSync(claudeDir, { recursive: true });
let settings = {};
let original = null;
if (fs.existsSync(settingsPath)) {
  original = fs.readFileSync(settingsPath, "utf8");
  try {
    settings = JSON.parse(original.replace(/^﻿/, ""));
  } catch (err) {
    console.error(`Not changing ${settingsPath}: it is not valid JSON (${err.message}). Fix it and run again.`);
    process.exit(1);
  }
}
const before = JSON.stringify(settings);

settings.hooks = settings.hooks || {};

// Remove handoff's own entries (identified by the installed script path) and nothing else.
function strip(event) {
  const groups = settings.hooks[event];
  if (!Array.isArray(groups)) return;
  for (const g of groups) if (Array.isArray(g.hooks)) g.hooks = g.hooks.filter((h) => !fwd(String(h.command || "")).includes(MARK));
  settings.hooks[event] = groups.filter((g) => !Array.isArray(g.hooks) || g.hooks.length);
  if (!settings.hooks[event].length) delete settings.hooks[event];
}
strip("UserPromptSubmit");
strip("UserPromptExpansion");

if (!uninstall) {
  fs.mkdirSync(hookDir, { recursive: true });
  for (const f of ["handoff.js", "clean.js"]) fs.copyFileSync(path.join(__dirname, f), path.join(hookDir, f));
  (settings.hooks.UserPromptSubmit = settings.hooks.UserPromptSubmit || []).push({ hooks: [{ ...hook }] });
  (settings.hooks.UserPromptExpansion = settings.hooks.UserPromptExpansion || []).push({ matcher: "handoff", hooks: [{ ...hook }] });
  // A skill named "handoff" makes /handoff a known command (listed in the / menu). The hook
  // intercepts it before expansion; the body only reaches a model if the hook is missing.
  fs.mkdirSync(skillDir, { recursive: true });
  fs.writeFileSync(
    path.join(skillDir, "SKILL.md"),
    [
      "---",
      "name: handoff",
      'description: Export this session\'s transcript to a .txt file in "Claude Handoffs" on the Desktop. /handoff = latest task, full; /handoff all = whole session, full; /handoff clean = latest task, compact (prompts, assistant text, subagent reports, file inventory, report/status files); /handoff clean all = whole session, compact. Runs locally through a hook; no model request.',
      'argument-hint: "[clean] [all]"',
      "disable-model-invocation: true",
      "---",
      "",
      "The /handoff hook did not run, so nothing was exported. Reply with exactly this line and nothing else:",
      '"The handoff hook is not active. Re-run the handoff installer, then start a new session."',
      "",
    ].join("\n"),
    "utf8"
  );
} else {
  fs.rmSync(hookDir, { recursive: true, force: true });
  fs.rmSync(skillDir, { recursive: true, force: true });
}
if (!Object.keys(settings.hooks).length) delete settings.hooks;

if (JSON.stringify(settings) === before && original !== null) {
  console.log("Settings already up to date.");
} else {
  if (original !== null) {
    const backup = `${settingsPath}.bak-handoff-${new Date().toISOString().replace(/[:.]/g, "-")}`;
    fs.writeFileSync(backup, original, "utf8");
    console.log(`Backed up settings to ${backup}`);
  }
  // Write atomically so an interrupted run never leaves a half-written settings file.
  const tmp = `${settingsPath}.handoff-tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(settings, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, settingsPath);
}
console.log(
  uninstall
    ? "Removed handoff. Start a new Claude Code session for the change to apply."
    : `Installed handoff -> ${hookDir}\nHook command (${usePowerShell ? "PowerShell" : process.platform === "win32" ? "Git Bash" : "sh"}): ${hook.command}\nStart a new Claude Code session, then type /handoff.`
);
