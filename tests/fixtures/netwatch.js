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

// Process ids below root (root included), with each one's name, as a Map pid -> name.
// A process id is accepted as a child only if it was created no earlier than its parent: process
// ids are reused, and a process keeps the id of a parent that has long exited, so without this
// an unrelated older process (a system service whose recorded parent id now belongs to a
// browser process) would be counted as part of the browser.
async function descendants(root, rootStart) {
  let rows = []; // [pid, ppid, start (comparable number), name]
  if (process.platform === "win32") {
    const ps = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const out = await run(ps, ["-NoProfile", "-NonInteractive", "-Command", "Get-CimInstance Win32_Process | ForEach-Object { \"$($_.ProcessId) $($_.ParentProcessId) $(if ($_.CreationDate) { $_.CreationDate.ToFileTimeUtc() } else { 0 }) $($_.Name)\" }"]);
    rows = out.split(/\r?\n/).map((l) => l.trim().split(/\s+/)).filter((c) => c.length >= 3).map((c) => [Number(c[0]), Number(c[1]), Number(c[2]) / 1e4 - 11644473600000, c.slice(3).join(" ")]);
  } else if (process.platform === "linux") {
    const boot = Date.now() - Number(fs.readFileSync("/proc/uptime", "utf8").split(" ")[0]) * 1000;
    for (const d of fs.readdirSync("/proc")) {
      if (!/^\d+$/.test(d)) continue;
      try {
        const st = fs.readFileSync(`/proc/${d}/stat`, "utf8");
        const f = st.slice(st.lastIndexOf(")") + 2).split(" ");
        rows.push([Number(d), Number(f[1]), boot + Number(f[19]) * 10, st.slice(st.indexOf("(") + 1, st.lastIndexOf(")"))]);
      } catch {}
    }
  } else {
    rows = (await run("/bin/ps", ["-axo", "pid=,ppid=,lstart=,comm="])).split("\n").map((l) => /^\s*(\d+)\s+(\d+)\s+(\w{3} \w{3}\s+\d+ [\d:]+ \d{4})\s+(.*)$/.exec(l)).filter(Boolean).map((m) => [Number(m[1]), Number(m[2]), Date.parse(m[3]), m[4]]);
  }
  const start = new Map(rows.map((r) => [r[0], r[2]]));
  const ids = new Map([[root, (rows.find((r) => r[0] === root) || [])[3] || "root"]]);
  const SLACK = 2000; // clock granularity (ps lstart has whole seconds)
  for (let grew = true; grew; ) {
    grew = false;
    for (const [pid, ppid, st, name] of rows) {
      if (!ids.has(ppid) || ids.has(pid)) continue;
      const parentStart = ppid === root ? rootStart : start.get(ppid);
      if (Number.isFinite(parentStart) && Number.isFinite(st) && st + SLACK < parentStart) continue; // older than its "parent": not a child
      ids.set(pid, name);
      grew = true;
    }
  }
  return ids;
}

async function connections(ids) {
  const seen = [];
  if (process.platform === "win32") {
    const out = await run(path.join(process.env.SystemRoot || "C:\\Windows", "System32", "netstat.exe"), ["-ano"]);
    for (const l of out.split(/\r?\n/)) {
      const c = l.trim().split(/\s+/);
      if (c[0] === "TCP" && c.length >= 5 && ids.has(Number(c[4]))) seen.push(`${c[2]} ${c[3]} pid ${c[4]} ${ids.get(Number(c[4]))}`);
    }
  } else if (process.platform === "linux") {
    const inodes = new Set();
    for (const pid of ids.keys()) {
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
        seen.push(`${addr}:${parseInt(port, 16)} st${c[3]}`); // (owner: one of the watched processes)
      }
    }
  } else if (process.platform === "darwin") {
    const out = await run("/usr/sbin/lsof", ["-nP", "-a", "-iTCP", "-p", [...ids.keys()].join(",")]);
    for (const l of out.split("\n").slice(1)) { const m = /->(\S+)/.exec(l); const c = l.trim().split(/\s+/); if (m) seen.push(`${m[1]} - pid ${c[1]} ${c[0]}`); }
  }
  return seen;
}

// Watches child (a ChildProcess) until it exits plus a grace period.
async function watchProcess(child, graceMs = 2500) {
  if (!["win32", "linux", "darwin"].includes(process.platform)) return { supported: false, remotes: [], all: [] };
  let exited = false;
  const gone = new Promise((r) => child.on("close", () => { exited = true; r(); }));
  const all = new Set();
  const rootStart = Date.now() - 5000; // the browser was started just before this call
  let ids = new Map([[child.pid, "root"]]);
  const tree = (async () => { while (!exited) { ids = await descendants(child.pid, rootStart); await new Promise((r) => setTimeout(r, 50)); } })();
  const poll = (async () => {
    let until = Infinity;
    while (Date.now() < until) {
      for (const s of await connections(ids)) all.add(s);
      if (exited && until === Infinity) until = Date.now() + graceMs;
      await new Promise((r) => setTimeout(r, 50));
    }
  })();
  await gone; await tree; await poll;
  const outside = [...all].filter((s) => { const ep = s.split(" ")[0]; return ep && !LOOPBACK.test(ep.replace(/:\d+$/, "")); });
  const remotes = outside.map((s) => s.split(" ")[0]);
  return { supported: true, remotes: [...new Set(remotes)], owners: [...new Set(outside.map((s) => s.replace(/ st\w+| [A-Z_]+(?= pid)/, "")))], all: [...all] };
}

module.exports = { watchProcess };
