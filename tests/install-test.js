// Installer test: runs src/install.js against a temporary CLAUDE_CONFIG_DIR that already
// holds user settings and other hooks, and checks they survive install, re-install and
// uninstall untouched. Never touches your real ~/.claude.
// Run: node tests/install-test.js
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const assert = require("assert");
const { execFileSync, spawnSync } = require("child_process");

const INSTALL = path.join(__dirname, "..", "src", "install.js");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "handoff-install-"));
const env = { ...process.env, CLAUDE_CONFIG_DIR: dir };
const settingsPath = path.join(dir, "settings.json");
const run = (...args) => execFileSync(process.execPath, [INSTALL, ...args], { env }).toString();
const read = () => JSON.parse(fs.readFileSync(settingsPath, "utf8"));

const original = {
  theme: "dark",
  model: "opus",
  permissions: { allow: ["Bash(npm test)"], deny: ["Read(./.env)"] },
  env: { FOO: "bar" },
  hooks: {
    UserPromptSubmit: [{ hooks: [{ type: "command", command: "echo existing-prompt-hook" }] }],
    PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "echo existing-bash-hook" }] }],
  },
};
fs.writeFileSync(settingsPath, JSON.stringify(original, null, 2));

let fail = 0;
const check = (name, fn) => {
  try {
    fn();
    console.log(`PASS  ${name}`);
  } catch (e) {
    console.log(`FAIL  ${name}: ${e.message}`);
    fail++;
  }
};
const isOurs = (h) => /hooks\/handoff\/handoff\.js/.test([h.command, ...(h.args || [])].join(" ").replace(/\\/g, "/"));
const ours = (s, ev) => (s.hooks[ev] || []).flatMap((g) => g.hooks || []).filter(isOurs);

run();
run(); // second run must not duplicate anything
const s = read();

check("other settings unchanged", () => {
  for (const k of ["theme", "model", "permissions", "env"]) assert.deepStrictEqual(s[k], original[k]);
});
check("existing hooks kept", () => {
  assert.deepStrictEqual(s.hooks.PreToolUse, original.hooks.PreToolUse);
  assert.deepStrictEqual(s.hooks.UserPromptSubmit[0], original.hooks.UserPromptSubmit[0]);
});
check("exactly one handoff hook per event after two installs", () => {
  assert.strictEqual(ours(s, "UserPromptSubmit").length, 1);
  assert.strictEqual(ours(s, "UserPromptExpansion").length, 1);
  assert.strictEqual(s.hooks.UserPromptExpansion.find((g) => g.hooks.some(isOurs)).matcher, "handoff");
});
check("scripts and skill installed", () => {
  for (const f of ["hooks/handoff/handoff.js", "hooks/handoff/clean.js", "hooks/handoff/media.js", "skills/handoff/SKILL.md"]) assert.ok(fs.existsSync(path.join(dir, f)), f);
});
check("one settings backup, equal to the original", () => {
  const b = fs.readdirSync(dir).filter((f) => f.startsWith("settings.json.bak-handoff-"));
  assert.strictEqual(b.length, 1);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(dir, b[0]), "utf8")), original);
});
check("installed hook passes ordinary prompts through silently", () => {
  const r = spawnSync(process.execPath, [path.join(dir, "hooks/handoff/handoff.js")], { input: JSON.stringify({ hook_event_name: "UserPromptSubmit", prompt: "fix the login bug" }) });
  assert.strictEqual(r.status, 0);
  assert.strictEqual(r.stdout.toString(), "");
});
check("installed hook blocks /handoff (never reaches the model)", () => {
  const r = spawnSync(process.execPath, [path.join(dir, "hooks/handoff/handoff.js")], { input: JSON.stringify({ hook_event_name: "UserPromptSubmit", prompt: "/handoff clean", transcript_path: path.join(dir, "missing.jsonl") }) });
  assert.strictEqual(JSON.parse(r.stdout.toString()).decision, "block");
});

run("--uninstall");
check("uninstall restores the original settings exactly", () => assert.deepStrictEqual(read(), original));
check("uninstall removes scripts and skill", () => {
  assert.ok(!fs.existsSync(path.join(dir, "hooks", "handoff")));
  assert.ok(!fs.existsSync(path.join(dir, "skills", "handoff")));
});

check("invalid settings.json is left untouched", () => {
  fs.writeFileSync(settingsPath, "{ not json");
  const r = spawnSync(process.execPath, [INSTALL], { env });
  assert.notStrictEqual(r.status, 0);
  assert.strictEqual(fs.readFileSync(settingsPath, "utf8"), "{ not json");
});

check("works with no existing settings.json", () => {
  fs.rmSync(settingsPath);
  run();
  assert.strictEqual(ours(read(), "UserPromptSubmit").length, 1);
  run("--uninstall");
  assert.deepStrictEqual(read(), {});
});

fs.rmSync(dir, { recursive: true, force: true });
console.log(fail ? `\n${fail} install check(s) failed` : "\nALL install-test CHECKS PASSED");
process.exit(fail ? 1 : 0);
