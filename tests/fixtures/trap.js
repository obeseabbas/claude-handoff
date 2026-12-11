// Test preload (node --require tests/fixtures/trap.js ...). Records and blocks any network
// use, child process, or filesystem call on a network/device path (\\host\share, //host,
// \\.\pipe\...). Each event is appended to $HANDOFF_TRAP_LOG; the tests expect it empty.
"use strict";
const fs = require("fs");
const LOG = process.env.HANDOFF_TRAP_LOG;
const append = fs.appendFileSync.bind(fs);
const record = (what) => {
  if (LOG) append(LOG, what + "\n");
};
const deny = (what) => {
  record(what);
  const e = new Error(`blocked by test trap: ${what}`);
  e.code = "EACCES";
  throw e;
};

// Network
for (const mod of ["net", "tls", "http", "https", "http2", "dgram", "dns"]) {
  const m = require(mod);
  for (const fn of ["connect", "createConnection", "request", "get", "createSocket", "lookup", "resolve", "resolve4", "resolve6", "resolveAny"]) {
    if (typeof m[fn] === "function") m[fn] = (...a) => deny(`NET ${mod}.${fn}`);
  }
}
require("net").Socket.prototype.connect = function () {
  deny("NET socket.connect");
};
if (typeof globalThis.fetch === "function") globalThis.fetch = () => deny("NET fetch");

// Child processes
const cp = require("child_process");
for (const fn of ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"]) {
  cp[fn] = (...a) => deny(`PROC ${fn} ${String(a[0])}`);
}

// Filesystem calls on network/device paths
// \\?\C:\... is the long-path form of a local path (Node 20's rmSync uses it on Windows): not network.
const NET = /^(?!\\\\\?\\[A-Za-z]:\\)(?:\\\\|\/\/|\\\/|\/\\|\/(?:net|Network|afs)(?:[\\/]|$))/i;
const fnames = ["existsSync", "statSync", "lstatSync", "readFileSync", "openSync", "readdirSync", "accessSync", "writeFileSync", "mkdirSync", "copyFileSync", "renameSync", "unlinkSync", "rmSync", "rmdirSync", "opendirSync", "createReadStream", "createWriteStream"];
for (const fn of fnames) {
  const orig = fs[fn];
  if (typeof orig !== "function") continue;
  fs[fn] = function (p, ...rest) {
    if (typeof p === "string" && NET.test(p)) {
      if (fn === "existsSync") {
        record(`FS ${fn} ${p}`);
        return false;
      }
      deny(`FS ${fn} ${p}`);
    }
    return orig.call(this, p, ...rest);
  };
}
for (const fn of ["realpathSync"]) {
  const orig = fs[fn];
  const wrapped = function (p, ...rest) {
    if (typeof p === "string" && NET.test(p)) deny(`FS ${fn} ${p}`);
    return orig.call(this, p, ...rest);
  };
  wrapped.native = function (p, ...rest) {
    if (typeof p === "string" && NET.test(p)) deny(`FS ${fn}.native ${p}`);
    return orig.native.call(this, p, ...rest);
  };
  fs[fn] = wrapped;
}
