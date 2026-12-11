"use strict";
// OS-level watch of the TCP connections a browser and its child processes open, while it
// prints. It sees every connection the operating system reports for those processes, inside
// or outside the browser's own network stack, not only those to a local test listener.
// Returns { supported, remotes: ["addr:port", ...] } with every non-loopback remote endpoint seen.
const { execFile } = require("child_process");
const fs = require("fs");
const path = require("path");

const LOOPBACK = /^(?:127\.|0\.0\.0\.0$|\[?::1\]?$|\[?::\]?$|::ffff:127\.|\*$)/;
const run = (file, args) => new Promise((res) => execFile(file, args, { encoding: "utf8", windowsHide: true, maxBuffer: 32 << 20 }, (e, out) => res(e ? "" : out)));

// Process ids below root (root included).
async function descendants(root) {
  const ids = new Set([root]);
  let pairs = [];
  if (process.platform === "win32") {
    const ps = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const out = await run(ps, ["-NoProfile", "-NonInteractive", "-Command", "Get-CimInstance Win32_Process | ForEach-Object { \"$($_.ProcessId) $($_.ParentProcessId)\" }"]);
    pairs = out.split(/\r?\n/).map((l) => l.trim().split(/\s+/).map(Number)).filter((p) => p.length === 2);
  } else if (process.platform === "linux") {
    for (const d of fs.readdirSync("/proc")) {
      if (!/^\d+$/.test(d)) continue;
      try { const st = fs.readFileSync(`/proc/${d}/stat`, "utf8"); pairs.push([Number(d), Number(st.slice(st.lastIndexOf(")") + 2).split(" ")[1])]); } catch {}
    }
  } else {
    pairs = (await run("/bin/ps", ["-axo", "pid=,ppid="])).split("\n").map((l) => l.trim().split(/\s+/).map(Number)).filter((p) => p.length === 2);
  }
  for (let grew = true; grew; ) {
    grew = false;
    for (const [pid, ppid] of pairs) if (ids.has(ppid) && !ids.has(pid)) { ids.add(pid); grew = true; }
  }
  return ids;
}

async function connections(ids) {
  const seen = [];
  if (process.platform === "win32") {
    const out = await run(path.join(process.env.SystemRoot || "C:\\Windows", "System32", "netstat.exe"), ["-ano"]);
    for (const l of out.split(/\r?\n/)) {
      const c = l.trim().split(/\s+/);
      if (c[0] === "TCP" && c.length >= 5 && ids.has(Number(c[4]))) seen.push(`${c[2]} ${c[3]}`);
    }
  } else if (process.platform === "linux") {
    const inodes = new Set();
    for (const pid of ids) {
      let fds = [];
      try { fds = fs.readdirSync(`/proc/${pid}/fd`); } catch { continue; }
      for (const fd of fds) { try { const m = /^socket:\[(\d+)\]$/.exec(fs.readlinkSync(`/proc/${pid}/fd/${fd}`)); if (m) inodes.add(m[1]); } catch {} }
    }
    for (const f of ["/proc/net/tcp", "/proc/net/tcp6"]) {
      let rows = [];
      try { rows = fs.readFileSync(f, "utf8").split("\n").slice(1); } catch { continue; }
      for (const r of rows) {
        const c = r.trim().split(/\s+/);
        if (c.length < 10 || !inodes.has(c[9])) continue;
        const [hex, port] = c[2].split(":");
        let addr = hex;
        if (hex.length === 8) addr = hex.match(/../g).reverse().map((h) => parseInt(h, 16)).join(".");
        else if (/^0{24}01000000$/i.test(hex)) addr = "::1";
        else if (/^0+$/.test(hex)) addr = "::";
        else if (/^0{16}FFFF0000/i.test(hex)) addr = "::ffff:" + hex.slice(24).match(/../g).reverse().map((h) => parseInt(h, 16)).join(".");
        seen.push(`${addr}:${parseInt(port, 16)} st${c[3]}`);
      }
    }
  } else if (process.platform === "darwin") {
    const out = await run("/usr/sbin/lsof", ["-nP", "-a", "-iTCP", "-p", [...ids].join(",")]);
    for (const l of out.split("\n").slice(1)) { const m = /->(\S+)/.exec(l); if (m) seen.push(m[1]); }
  }
  return seen;
}

// Watches child (a ChildProcess) until it exits plus a grace period.
async function watchProcess(child, graceMs = 2500) {
  if (!["win32", "linux", "darwin"].includes(process.platform)) return { supported: false, remotes: [], all: [] };
  let exited = false;
  const gone = new Promise((r) => child.on("close", () => { exited = true; r(); }));
  const all = new Set();
  let ids = new Set([child.pid]);
  const tree = (async () => { while (!exited) { ids = await descendants(child.pid); await new Promise((r) => setTimeout(r, 50)); } })();
  const poll = (async () => {
    let until = Infinity;
    while (Date.now() < until) {
      for (const s of await connections(ids)) all.add(s);
      if (exited && until === Infinity) until = Date.now() + graceMs;
      await new Promise((r) => setTimeout(r, 50));
    }
  })();
  await gone; await tree; await poll;
  const remotes = [...all].map((s) => s.split(" ")[0]).filter((ep) => ep && !LOOPBACK.test(ep.replace(/:\d+$/, "")));
  return { supported: true, remotes: [...new Set(remotes)], all: [...all] };
}

module.exports = { watchProcess };
