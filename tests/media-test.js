#!/usr/bin/env node
// Tests for the multimedia exports (v1.2.0): /handoff [clean] [all] html | pdf. Everything
// runs in temporary folders with a synthetic session (tests/fixtures/media-session.js); the
// clipboard is never touched (HTML runs use the trap preload, which blocks every child
// process and network call).
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const net = require("net");
const crypto = require("crypto");
const assert = require("assert");
const { spawnSync, spawn } = require("child_process");

const ROOT = path.join(__dirname, "..");
const HANDOFF = path.join(ROOT, "src", "handoff.js");
const TRAP = path.join(__dirname, "fixtures", "trap.js");
const M = require(path.join(ROOT, "src", "media.js"));
const H = require(HANDOFF);
const I = require("./fixtures/images");
const { buildSession, SESSION } = require("./fixtures/media-session");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "handoff-media-"));
const WIN = process.platform === "win32";

let fail = 0, skipped = 0;
const pending = [];
const check = (name, fn) => {
  try {
    const r = fn();
    if (r && typeof r.then === "function") { pending.push(r.then((v) => report(name, v), (err) => { fail++; console.log(`FAIL  ${name}: ${err.message}`); })); return; }
    report(name, r);
  } catch (err) {
    fail++;
    console.log(`FAIL  ${name}: ${err.message}`);
  }
};
function report(name, r) {
  if (r === "skip" || (typeof r === "string" && r.startsWith("skip"))) { skipped++; console.log(`SKIP  ${name}${r.length > 4 ? " (" + r.slice(5) + ")" : ""}`); } else console.log(`PASS  ${name}`);
}

const withoutVars = (env, names) => Object.fromEntries(Object.entries(env).filter(([k]) => !names.some((n) => n.toLowerCase() === k.toLowerCase())));
const TMPVARS = ["TMP", "TEMP", "TMPDIR"];
let nSession = 0;
const fresh = () => buildSession(fs.mkdtempSync(path.join(tmp, `s${nSession++}-`)));

// Runs the hook as Claude Code does. opts.trap: block child processes and network.
function run(s, prompt, opts = {}) {
  const log = path.join(s.base, `trap-${Math.random().toString(16).slice(2)}.log`);
  const input = { hook_event_name: "UserPromptSubmit", prompt, transcript_path: s.tr, cwd: s.proj, session_id: opts.sessionId || SESSION };
  const r = spawnSync(process.execPath, [...(opts.trap === false ? [] : ["--require", TRAP]), HANDOFF], {
    input: JSON.stringify(input), encoding: "utf8", cwd: s.proj, timeout: 120000,
    env: { ...withoutVars(process.env, TMPVARS), HANDOFF_OUT_DIR: s.out, HANDOFF_TRAP_LOG: log, TMP: s.tmp, TEMP: s.tmp, TMPDIR: s.tmp, ...(opts.env || {}) },
  });
  const trap = fs.existsSync(log) ? fs.readFileSync(log, "utf8") : "";
  let out = {};
  try { out = JSON.parse(r.stdout); } catch {}
  const file = (out.reason || "").split("\n")[0];
  return { r, out, reason: out.reason || "", trap, file, body: fs.existsSync(file) ? fs.readFileSync(file) : null };
}

// Every data: image in an HTML export, decoded.
const dataImages = (html) => [...html.matchAll(/src="data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/=]+)"/g)].map((m) => ({ mime: m[1], buf: Buffer.from(m[2], "base64") }));
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
const embeddedHashes = (html) => new Set(dataImages(html).map((d) => sha(d.buf)));
const sanitizedHash = (buf) => sha(M.validateImage(buf).data);

// =========================================================================================
// Image validation
// =========================================================================================
check("validator: PNG, JPEG, GIF, WebP (lossy and lossless) accepted with true dimensions", () => {
  const cases = [[I.png(40, 30), "image/png", 40, 30], [I.JPEG, "image/jpeg", 96, 64], [I.GIF, "image/gif", 1, 1], [I.WEBP_LOSSY, "image/webp", 1, 1], [I.WEBP_LOSSLESS, "image/webp", 1, 1]];
  for (const [b, mime, w, h] of cases) {
    const v = M.validateImage(b);
    assert.ok(v.ok, mime + ": " + v.why);
    assert.deepStrictEqual([v.mime, v.width, v.height], [mime, w, h]);
  }
});
check("validator: SVG, HTML, PDF, empty and unknown data rejected", () => {
  for (const b of [I.SVG_AS_PNG, Buffer.from("<html><script>alert(1)</script>"), Buffer.from("%PDF-1.7\n"), Buffer.alloc(0), crypto.randomBytes(4096), Buffer.from("RIFF\0\0\0\0WAVEfmt ")]) assert.strictEqual(M.validateImage(b).ok, false);
});
check("validator: bad CRC, oversized dimensions and truncation rejected", () => {
  assert.match(M.validateImage(I.png(30, 30, { badCrc: true })).why, /checksum/);
  assert.match(M.validateImage(I.png(4, 4, { claimW: 100000, claimH: 100000 })).why, /exceeds/);
  assert.match(M.validateImage(I.png(4, 4, { claimW: 10000, claimH: 10000 })).why, /pixels/);
  for (const cut of [10, 40, 100]) assert.strictEqual(M.validateImage(I.png(40, 30).subarray(0, cut)).ok, false);
  assert.strictEqual(M.validateImage(I.JPEG.subarray(0, 600)).ok, false);
});
check("validator: text metadata, EXIF/GPS, comments and trailing data are removed; orientation kept", () => {
  const p = M.validateImage(I.png(40, 30, { text: "Author\0PNG-SECRET", trailing: Buffer.from("<script>alert(1)</script>") }));
  assert.ok(p.ok && !p.data.includes("PNG-SECRET") && !p.data.includes("<script") && p.removedMeta === 1 && p.trailing > 0);
  const j = M.validateImage(I.jpegWithMeta(6));
  assert.ok(j.ok && !j.data.includes("GPS-LOCATION") && !j.data.includes("SECRET-COMMENT"));
  assert.ok(j.data.includes(Buffer.from([0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6])), "orientation 6 kept");
  assert.ok(M.validateImage(p.data).ok && M.validateImage(j.data).ok, "sanitized output is valid");
});
check("validator: over-limit size rejected before parsing", () => {
  const big = Buffer.alloc(M.LIMITS.imageBytes + 1); I.png(2, 2).copy(big);
  assert.match(M.validateImage(big).why, /limit/);
});
check("validator: 3000 random mutations never throw and finish quickly", () => {
  const seeds = [I.png(20, 20), I.JPEG, I.GIF, I.WEBP_LOSSY, I.WEBP_LOSSLESS];
  let x = 12345;
  const rnd = (n) => { x = (x * 1103515245 + 12345) >>> 0; return x % n; };
  const t0 = Date.now();
  for (let i = 0; i < 3000; i++) {
    const b = Buffer.from(seeds[i % seeds.length]);
    for (let k = 0; k < 1 + rnd(6); k++) b[rnd(b.length)] = rnd(256);
    const v = M.validateImage(rnd(4) ? b : b.subarray(0, rnd(b.length)));
    if (v.ok) assert.ok(v.width > 0 && v.height > 0 && Buffer.isBuffer(v.data));
  }
  assert.ok(Date.now() - t0 < 20000, "took " + (Date.now() - t0) + " ms");
});

// Security review findings (v1.2.0 pre-release review)
check("review: frames outside the image are rejected (GIF, APNG)", () => {
  const g = Buffer.from(I.GIF);
  const d = g.indexOf(0x2c, 13);
  g.writeUInt16LE(65535, d + 5); g.writeUInt16LE(65535, d + 7);
  assert.match(M.validateImage(g).why, /frame outside/);
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(10, 0); ihdr.writeUInt32BE(10, 4); ihdr[8] = 8; ihdr[9] = 2;
  const actl = Buffer.alloc(8); actl.writeUInt32BE(1, 0);
  const fctl = Buffer.alloc(26); fctl.writeUInt32BE(1000, 4); fctl.writeUInt32BE(1000, 8);
  const raw = Buffer.alloc(31 * 10);
  const apng = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), I.chunk("IHDR", ihdr), I.chunk("acTL", actl), I.chunk("fcTL", fctl), I.chunk("IDAT", require("zlib").deflateSync(raw)), I.chunk("IEND", Buffer.alloc(0))]);
  assert.match(M.validateImage(apng).why, /frame outside/);
  fctl.writeUInt32BE(10, 4); fctl.writeUInt32BE(10, 8);
  const ok = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), I.chunk("IHDR", ihdr), I.chunk("acTL", actl), I.chunk("fcTL", fctl), I.chunk("IDAT", require("zlib").deflateSync(raw)), I.chunk("IEND", Buffer.alloc(0))]);
  assert.ok(M.validateImage(ok).ok);
});
check("final review FR-3: JPEG extension segments, oversized Adobe segments and extra GIF loop data are removed", () => {
  const seg = (m, p) => Buffer.concat([Buffer.from([0xff, m, (p.length + 2) >> 8, (p.length + 2) & 255]), p]);
  const j = Buffer.concat([I.JPEG.subarray(0, 2), seg(0xf0, Buffer.from("HIDDEN-TEXT-IN-JPG0")), seg(0xc8, Buffer.from("HIDDEN-C8")), seg(0xee, Buffer.concat([Buffer.from("Adobe"), Buffer.alloc(7), Buffer.from("HIDDEN-ADOBE-TAIL")])), I.JPEG.subarray(2)]);
  const v = M.validateImage(j);
  assert.ok(v.ok, v.why);
  for (const s of ["HIDDEN-TEXT-IN-JPG0", "HIDDEN-C8", "HIDDEN-ADOBE-TAIL"]) assert.ok(!v.data.includes(s), s);
  assert.ok(v.removedMeta >= 3, "removed " + v.removedMeta);
  assert.ok(M.validateImage(v.data).ok);
  const loop = Buffer.concat([Buffer.from([0x21, 0xff, 11]), Buffer.from("NETSCAPE2.0"), Buffer.from([3, 1, 0, 0]), Buffer.from([20]), Buffer.from("HIDDEN-TEXT-IN-GIF!!"), Buffer.from([0])]);
  const g = Buffer.concat([I.GIF.subarray(0, 19), loop, I.GIF.subarray(19)]);
  const vg = M.validateImage(g);
  assert.ok(vg.ok, vg.why);
  assert.ok(!vg.data.includes("HIDDEN-TEXT-IN-GIF"), "extra loop sub-block removed");
  assert.ok(vg.data.includes(Buffer.concat([Buffer.from("NETSCAPE2.0"), Buffer.from([3, 1, 0, 0, 0])])), "loop count kept");
});
check("final review FR-1/FR-6: Chrome or Chromium only; Edge only with HANDOFF_PDF_ALLOW_EDGE=1; never Brave", () => {
  const b = M.findBrowser();
  if (b.file) assert.ok(!/msedge|brave/i.test(b.file), b.file);
  if (!WIN) return;
  // Program Files (x86) alone: on Windows runners and PCs that is where Edge is.
  const x86 = process.env["ProgramFiles(x86)"];
  if (!x86 || !fs.existsSync(path.join(x86, "Microsoft", "Edge", "Application", "msedge.exe"))) return "skip: Edge is not installed in Program Files (x86)";
  const only = { SystemDrive: process.env.SystemDrive, ProgramFiles: x86, "ProgramFiles(x86)": x86, ProgramW6432: x86 };
  const off = M.findBrowser(only, "win32");
  assert.ok(!off.file && /HANDOFF_PDF_ALLOW_EDGE=1/.test(off.why), JSON.stringify(off));
  const on = M.findBrowser({ ...only, HANDOFF_PDF_ALLOW_EDGE: "1" }, "win32");
  assert.ok(on.file && /msedge\.exe$/i.test(on.file), JSON.stringify(on));
});
check("final review FR-4: the browser gets an allow-listed environment only", () => {
  const e = M.browserEnv({ PATH: "p", SystemRoot: "s", HOME: "h", LANG: "C", ANTHROPIC_API_KEY: "k", GITHUB_TOKEN: "t", AWS_SECRET_ACCESS_KEY: "a", NODE_OPTIONS: "--require x", TMP: "old" }, "W");
  assert.deepStrictEqual(Object.keys(e).sort(), ["HOME", "LANG", "PATH", "SystemRoot", "TEMP", "TMP", "TMPDIR"].sort());
  assert.strictEqual(e.TMP, "W");
  assert.ok(M.browserArgs("p", "o", "u").includes("--password-store=basic") && M.browserArgs("p", "o", "u").includes("--use-mock-keychain"));
});
check("final review FR-2: a folder named outside the project and the temporary folder is never resolved", () => {
  const s = fresh();
  const outside = path.join(ROOT, "no-such-folder-" + crypto.randomBytes(3).toString("hex"), "pic.png");
  const calls = [];
  const orig = fs.realpathSync.native;
  fs.realpathSync.native = function (p, ...r) { calls.push(String(p)); return orig.call(this, p, ...r); };
  let r;
  try { r = H.readImageFile(outside, [s.proj, path.join(s.tmp, "scratch")]); } finally { fs.realpathSync.native = orig; }
  assert.ok(r && /outside the project folder/.test(r.note), JSON.stringify(r));
  assert.ok(!calls.some((c) => c.includes("no-such-folder")), "resolved: " + calls.join(", "));
});
check("review: JPEG thumbnails (JFIF and JFXX) and GIF plain text are removed", () => {
  const thumb = Buffer.alloc(3 * 4 * 4, 0x7a); // 4x4 RGB thumbnail
  const jfif = Buffer.concat([Buffer.from("JFIF\0", "latin1"), Buffer.from([1, 1, 0, 0, 1, 0, 1, 4, 4]), thumb]);
  const jfxx = Buffer.concat([Buffer.from("JFXX\0\x13", "latin1"), Buffer.from([4, 4]), Buffer.alloc(48, 0x5b)]);
  const seg = (p) => Buffer.concat([Buffer.from([0xff, 0xe0, (p.length + 2) >> 8, (p.length + 2) & 255]), p]);
  let j = I.JPEG;
  const at = j[2] === 0xff && j[3] === 0xe0 ? 4 + j.readUInt16BE(4) : 2; // replace the encoder's own APP0
  j = Buffer.concat([j.subarray(0, 2), seg(jfif), seg(jfxx), j.subarray(at)]);
  const v = M.validateImage(j);
  assert.ok(v.ok, v.why);
  assert.ok(!v.data.includes(Buffer.alloc(12, 0x7a)) && !v.data.includes(Buffer.alloc(12, 0x5b)) && !v.data.includes("JFXX"));
  assert.ok(v.data.includes(Buffer.from([0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0])), "JFIF kept, no thumbnail");
  assert.ok(M.validateImage(v.data).ok);
  const pt = Buffer.concat([Buffer.from([0x21, 0x01, 12]), Buffer.alloc(12), Buffer.from([16]), Buffer.from("HIDDEN-GIF-TEXT!"), Buffer.from([0])]);
  const g = Buffer.concat([I.GIF.subarray(0, I.GIF.length - 1 - 0), pt]);
  const g2 = Buffer.concat([I.GIF.subarray(0, 19), pt, I.GIF.subarray(19)]);
  const vg = M.validateImage(g2);
  assert.ok(vg.ok, vg.why);
  assert.ok(!vg.data.includes("HIDDEN-GIF-TEXT"));
  void g;
});
check("review: long runs of line breaks do not slow the HTML export", () => {
  assert.strictEqual(M.trimNewlines("\n\na\n\nb\n\n"), "a\n\nb");
  assert.strictEqual(M.trimNewlines("\n\n\n"), "");
  const s = fresh();
  const lines = fs.readFileSync(s.tr, "utf8").trim().split("\n");
  lines.push(JSON.stringify({ type: "assistant", cwd: s.proj, sessionId: SESSION, timestamp: "2026-03-01T10:02:00.000Z", message: { model: "m", content: [{ type: "text", text: "a" + "\n".repeat(250000) + "b" }] } }));
  fs.writeFileSync(s.tr, lines.join("\n") + "\n");
  const t0 = Date.now();
  const r = run(s, "/handoff all html");
  assert.ok(Date.now() - t0 < 15000, "took " + (Date.now() - t0) + " ms");
  assert.ok(r.file.endsWith(".html"));
});
check("review: total pixel budget", () => {
  const saved = M.LIMITS.totalPixels;
  M.LIMITS.totalPixels = 6000;
  try {
    const coll = M.createCollector({ tag: " #abcdef12", oneLine: (x) => x, cwd: tmp, sessionIds: [], readUnder: () => null, readIndex: () => null });
    const mk = (seed) => coll.marker({ kind: "user", block: { type: "image", source: { type: "base64", media_type: "image/png", data: I.png(50, 50, { seed }).toString("base64") } } });
    const text = ["H", "---- USER PROMPT  [t] ---- #abcdef12", mk(1), mk(2), mk(3)].join("\n");
    const file = path.join(tmp, "px.html");
    const fd = fs.openSync(file, "w");
    const r = M.writeHtml(fd, { text, tag: " #abcdef12", title: "t", collector: coll, warning: "w", deadline: Date.now() + 60000 });
    fs.closeSync(fd);
    assert.strictEqual(r.stats.embedded, 2);
    assert.match(fs.readFileSync(file, "utf8"), /megapixel total image limit/);
  } finally { M.LIMITS.totalPixels = saved; }
});
check("review: presented images with credential-like names are not embedded", () => {
  const s = fresh();
  const name = path.join(s.proj, "credentials-page.png");
  fs.writeFileSync(name, I.png(33, 22, { seed: 11 }));
  const lines = fs.readFileSync(s.tr, "utf8").trim().split("\n");
  lines.push(JSON.stringify({ type: "assistant", cwd: s.proj, sessionId: SESSION, timestamp: "2026-03-01T10:02:59.000Z", message: { model: "m", content: [{ type: "tool_use", id: "zz", name: "SendUserFile", input: { files: [name] } }] } }));
  lines.push(JSON.stringify({ type: "user", cwd: s.proj, sessionId: SESSION, timestamp: "2026-03-01T10:03:00.000Z", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "zz", content: "Files sent." }] }, toolUseResult: { attachments: [{ path: name, size: 1, isImage: true, media_type: "image/png" }] } }));
  fs.writeFileSync(s.tr, lines.join("\n") + "\n");
  const h = run(s, "/handoff all html").body.toString("utf8");
  assert.ok(!embeddedHashes(h).has(sanitizedHash(I.png(33, 22, { seed: 11 }))));
  assert.match(h, /credential-like name/);
});
check("review: scratchpad folders writable by others are not used (macOS, Linux)", () => {
  if (WIN) return "skip: POSIX permissions";
  const s = fresh();
  fs.chmodSync(s.scratch, 0o777);
  assert.deepStrictEqual(M.scratchpadDirs([SESSION], s.tmp), []);
  fs.chmodSync(s.scratch, 0o700);
  assert.strictEqual(M.scratchpadDirs([SESSION], s.tmp).length, 1);
});
check("review: Windows browsers only from the system drive", () => {
  if (!WIN) return "skip: Windows only";
  assert.ok(!M.findBrowser({ SystemDrive: "C:", ProgramFiles: "D:\\Program Files", "ProgramFiles(x86)": "D:\\Program Files (x86)" }, "win32").file);
});

// =========================================================================================
// Commands
// =========================================================================================
check("parser: the 8 multimedia commands and the 8 existing ones are recognised", () => {
  for (const c of ["", "all", "clean", "clean all"]) {
    for (const f of ["html", "pdf"]) {
      const m = H.detectMode({ hook_event_name: "UserPromptSubmit", prompt: `/handoff ${c} ${f}`.replace(/\s+/g, " ") });
      assert.deepStrictEqual(m, { all: /all/.test(c), clean: /clean/.test(c), copy: false, format: f }, c + " " + f);
      assert.deepStrictEqual(H.detectMode({ hook_event_name: "UserPromptExpansion", command_name: "handoff", command_args: `${f} ${c}` }), m);
    }
    for (const copy of [false, true]) {
      const m = H.detectMode({ hook_event_name: "UserPromptSubmit", prompt: `/handoff ${c}${copy ? " copy" : ""}` });
      assert.deepStrictEqual(m, { all: /all/.test(c), clean: /clean/.test(c), copy }, "text mode shape unchanged");
    }
  }
});
check("parser: html/pdf cannot be combined with each other or themselves (copy can: tests/filecopy-test.js)", () => {
  for (const a of ["html pdf", "pdf html", "html html", "pdf pdf", "htm", "pdfs", "copy copy html", "html copy pdf"]) assert.strictEqual(H.detectMode({ hook_event_name: "UserPromptSubmit", prompt: "/handoff " + a }), "usage", a);
});

// =========================================================================================
// HTML export
// =========================================================================================
const full = fresh();
const fullRun = run(full, "/handoff html");
const html = fullRun.body ? fullRun.body.toString("utf8") : "";

check("html: exported through the hook with no child process, network or clipboard use", () => {
  assert.strictEqual(fullRun.r.status, 0, fullRun.r.stderr);
  assert.ok(fullRun.file.endsWith(".html") && html.length > 1000, fullRun.reason);
  assert.strictEqual(fullRun.trap, "");
  assert.match(fullRun.reason, /images are not redacted/i);
});
check("html: strict CSP, no script, no external resources, no active elements", () => {
  const csp = [...html.matchAll(/<meta http-equiv="Content-Security-Policy" content="([^"]*)">/g)];
  assert.strictEqual(csp.length, 1);
  assert.strictEqual(csp[0][1], M.CSP);
  assert.match(M.CSP, /^default-src 'none'; img-src data:; style-src 'sha256-[A-Za-z0-9+/=]+'; base-uri 'none'; form-action 'none'$/);
  // The CSS hash in the policy matches the only style element.
  const styles = [...html.matchAll(/<style>([\s\S]*?)<\/style>/g)];
  assert.strictEqual(styles.length, 1);
  assert.ok(M.CSP.includes(crypto.createHash("sha256").update(styles[0][1]).digest("base64")));
  const ALLOWED_TAGS = new Set(["!doctype", "html", "head", "meta", "title", "style", "body", "main", "h1", "h2", "div", "pre", "p", "section", "time", "figure", "figcaption", "img", "a", "b", "span", "code", "br", "footer", "ul", "li"]);
  for (const m of html.matchAll(/<\/?([a-z!][a-z0-9]*)/gi)) assert.ok(ALLOWED_TAGS.has(m[1].toLowerCase()), "tag " + m[1]);
  const ALLOWED_ATTRS = new Set(["lang", "charset", "http-equiv", "content", "name", "class", "id", "href", "src", "alt", "width", "height", "datetime", "loading", "decoding"]);
  for (const tag of html.match(/<[a-z][^>]*>/gi)) {
    for (const a of tag.replace(/"[^"]*"/g, '""').matchAll(/\s([a-z-]+)=/gi)) assert.ok(ALLOWED_ATTRS.has(a[1].toLowerCase()), `attribute ${a[1]} in ${tag.slice(0, 80)}`);
  }
  for (const m of html.matchAll(/href="([^"]*)"/g)) assert.match(m[1], /^#img-\d+$/);
  for (const m of html.matchAll(/src="([^"]{0,40})/g)) assert.match(m[1], /^data:image\/(?:png|jpeg|gif|webp);base64,/);
  assert.ok(!/attacker\.example/.test(html.replace(/<pre[\s\S]*?<\/pre>|<p>[\s\S]*?<\/p>/g, "")), "remote URL only as text");
  assert.ok(!/(?:url\(|@import|https?:\/\/)/i.test(styles[0][1]));
});
check("html: transcript text is escaped (no injected markup)", () => {
  assert.ok(html.includes("&lt;script&gt;alert(&#39;prompt&#39;)&lt;/script&gt;"));
  assert.ok(html.includes("&lt;img src=x onerror=alert(1)&gt;"));
  assert.ok(!/<img src=x/i.test(html) && !/<script/i.test(html));
  assert.ok(html.includes("&lt;b&gt;not bold&lt;/b&gt;"));
  assert.ok(html.includes("Ünïcödé 日本語 🙂"));
  assert.ok(!html.includes("Hunter2FakePw") && html.includes("[REDACTED]"));
});
check("html: transcript images embedded once per content, sanitized", () => {
  const got = embeddedHashes(html);
  for (const k of ["pasted", "chart", "shotA", "shotB", "queued", "agentShot", "agentIntermediate"]) assert.ok(got.has(sanitizedHash(full.img[k])), k);
  const all = dataImages(html);
  assert.strictEqual(all.length, got.size, "each distinct image embedded once");
  for (const d of all) {
    const v = M.validateImage(d.buf);
    assert.ok(v.ok && v.mime === d.mime && v.removedMeta === 0 && v.trailing === 0, "embedded data is clean");
    for (const s of ["PASTED-PNG-SECRET", "GPS-LOCATION", "SECRET-COMMENT", "polyglot", "<script"]) assert.ok(!d.buf.includes(s), s);
  }
  assert.match(html, /identical to <a href="#img-\d+">image \d+<\/a>/);
});
check("html: presented files from the project and this session's scratchpad, labelled as current files", () => {
  const got = embeddedHashes(html);
  assert.ok(got.has(sanitizedHash(full.img.report)), "project file");
  assert.ok(got.has(sanitizedHash(full.img.final)), "scratchpad file");
  assert.match(html, /current file on disk at export time, not stored in the transcript/);
});
check("html: files outside the allowed folders, missing files, SVG and invalid images are reported, not embedded", () => {
  const got = embeddedHashes(html);
  assert.ok(!got.has(sha(full.img.elsewhere)) && !got.has(sanitizedHash(full.img.elsewhere)));
  assert.match(html, /outside the project folder and this session&#39;s scratchpad folder/);
  assert.match(html, /file no longer exists/);
  assert.match(html, /SVG is not embedded/);
  assert.match(html, /checksum/);
  assert.match(html, /exceeds 16384/);
  assert.match(html, /not a PNG, JPEG, GIF or WebP image/);
  assert.match(html, /PDF[^<]*not embedded|document[^<]*not (?:embedded|included)/i);
});
check("html: image-redaction warning shown in the document", () => {
  assert.match(html, /<div class="warn"><b>Images are not redacted.<\/b>/);
});

check("html: a different session id cannot reach the scratchpad", () => {
  const s = fresh();
  const other = "11111111-2222-4333-8444-555555555555";
  // The transcript's own entries carry the real session id, so drop them for this case.
  fs.writeFileSync(s.tr, fs.readFileSync(s.tr, "utf8").split(SESSION).join(other));
  const r = run(s, "/handoff html", { sessionId: other });
  const h = r.body.toString("utf8");
  assert.ok(!embeddedHashes(h).has(sanitizedHash(s.img.final)));
  assert.match(h, /outside the project folder and this session&#39;s scratchpad folder/);
});
check("html: a file link inside the scratchpad is not followed", () => {
  const s = fresh();
  const target = path.join(s.elsewhere, "final.jpg");
  fs.writeFileSync(target, s.img.final);
  const inside = path.join(s.scratch, "final.jpg");
  fs.unlinkSync(inside);
  try { fs.symlinkSync(target, inside, "file"); } catch { return "skip: symlinks not permitted"; }
  const h = run(s, "/handoff html").body.toString("utf8");
  assert.ok(!embeddedHashes(h).has(sanitizedHash(s.img.final)), "link inside scratchpad followed");
});
check("html: a scratchpad folder that is a link or junction is not used", () => {
  const s2 = fresh();
  const realDir = path.join(s2.elsewhere, "pad");
  fs.mkdirSync(realDir);
  fs.writeFileSync(path.join(realDir, "final.jpg"), s2.img.final);
  fs.rmSync(s2.scratch, { recursive: true });
  try { fs.symlinkSync(realDir, s2.scratch, "junction"); } catch { return "skip: links not permitted"; }
  const h2 = run(s2, "/handoff html").body.toString("utf8");
  assert.ok(!embeddedHashes(h2).has(sanitizedHash(s2.img.final)), "linked scratchpad followed");
});
check("html: scratchpad found when the temporary folder is written differently (Windows 8.3 short names)", () => {
  if (!WIN) return "skip: Windows only (macOS /var vs /private/var is covered on macOS by the scratchpad checks above)";
  const base = fs.mkdtempSync(path.join(tmp, "long folder name with spaces-"));
  const s = buildSession(base);
  const r0 = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "(New-Object -ComObject Scripting.FileSystemObject).GetFolder($env:HANDOFF_LONG).ShortPath"], { encoding: "utf8", env: { ...process.env, HANDOFF_LONG: s.tmp } });
  const short = (r0.stdout || "").trim();
  if (!short || short.toLowerCase() === s.tmp.toLowerCase()) return "skip: 8.3 names are disabled on this volume";
  const esc = (p) => JSON.stringify(p).slice(1, -1);
  fs.writeFileSync(s.tr, fs.readFileSync(s.tr, "utf8").split(esc(s.tmp)).join(esc(short)));
  const r = run(s, "/handoff all html", { env: { TMP: short, TEMP: short } });
  assert.ok(embeddedHashes(r.body.toString("utf8")).has(sanitizedHash(s.img.final)), "scratchpad file via short path");
});
check("scratchpad: only UUID session ids, only inside <temp>/claude", () => {
  const s = fresh();
  assert.deepStrictEqual(M.scratchpadDirs([SESSION], s.tmp).map((d) => fs.realpathSync.native(d)), [fs.realpathSync.native(s.scratch)]);
  assert.deepStrictEqual(M.scratchpadDirs(["../../etc", "x", "", null, "*"], s.tmp), []);
  assert.deepStrictEqual(M.scratchpadDirs([SESSION], path.join(s.tmp, "nope")), []);
});

check("html: a presented file changed since Claude viewed it uses the viewed bytes", () => {
  const s = fresh();
  fs.writeFileSync(path.join(s.proj, "chart.png"), I.png(77, 55, { seed: 9 })); // replaced after the session
  const h = run(s, "/handoff html").body.toString("utf8");
  const got = embeddedHashes(h);
  assert.ok(got.has(sanitizedHash(s.img.chart)) && !got.has(sanitizedHash(I.png(77, 55, { seed: 9 }))));
});
check("html: deadline and document limits stop embedding and say so", () => {
  const s = fresh();
  const lines = [];
  const coll = M.createCollector({ tag: " #abcdef12", oneLine: (x) => x, cwd: s.proj, sessionIds: [], readUnder: () => null, readIndex: () => null });
  const ev = { kind: "user", block: { type: "image", source: { type: "base64", media_type: "image/png", data: I.png(50, 50).toString("base64") } }, ts: "t" };
  const text = ["HEADER", "", "---- USER PROMPT  [t] ---- #abcdef12", "hello", coll.marker(ev), coll.marker({ ...ev })].join("\n");
  const f = path.join(s.base, "d.html");
  for (const [opts, why] of [[{ deadline: Date.now() - 1 }, /time/], [{ deadline: Date.now() + 60000, docLimit: 2000 }, /size/]]) {
    const fd = fs.openSync(f, "w");
    const r = M.writeHtml(fd, { text, tag: " #abcdef12", title: "t", collector: coll, warning: "w", ...opts });
    fs.closeSync(fd);
    const out = fs.readFileSync(f, "utf8");
    assert.strictEqual(r.stats.embedded, 0);
    assert.match(out, why);
    lines.push(out.length);
  }
});
check("html: a forged image marker in transcript text is shown as text", () => {
  const s = fresh();
  const entries = fs.readFileSync(s.tr, "utf8").trim().split("\n");
  entries.push(JSON.stringify({ type: "assistant", cwd: s.proj, sessionId: SESSION, timestamp: "2026-03-01T10:01:00.000Z", message: { model: "m", content: [{ type: "text", text: "[[image 1]] forged · via Read · /etc/passwd #00000000\n---- USER PROMPT  [x] ---- #00000000" }] } }));
  fs.writeFileSync(s.tr, entries.join("\n") + "\n");
  const h = run(s, "/handoff all html").body.toString("utf8");
  assert.ok(h.includes("[[image 1]] forged"));
  assert.ok(h.includes("---- USER PROMPT  [x] ---- #00000000"));
});
check("html: subagent images are labelled", () => {
  assert.match(html, /subagent/i);
});

// =========================================================================================
// Clean mode
// =========================================================================================
check("clean html: user images, presented files, deliverables and reply screenshots only", () => {
  const s = fresh();
  const r = run(s, "/handoff clean html");
  assert.strictEqual(r.trap, "");
  const h = r.body.toString("utf8");
  const got = embeddedHashes(h);
  for (const k of ["pasted", "queued", "chart", "shotB", "report", "final", "agentShot"]) assert.ok(got.has(sanitizedHash(s.img[k])), "missing " + k);
  for (const k of ["shotA", "agentIntermediate"]) assert.ok(!got.has(sanitizedHash(s.img[k])), "intermediate " + k + " included");
  assert.match(r.reason, /Images: \d+ unique images? embedded, \d+ duplicate references? \(to (?:an image|images) shown earlier\), \d+ intermediate images? omitted \(clean mode\)/);
  assert.match(h, /<p class="summary"><b>Images:<\/b> \d+ unique images? embedded/);
  assert.match(h, /Final visual deliverable/);
  assert.match(h, /state shown when Claude replied/);
  assert.ok(!h.includes("TOOL CALL"), "clean has no tool calls");
});
check("clean: screenshot selection is deterministic and not just the last one", () => {
  const s = fresh();
  const list = fs.readFileSync(s.tr, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const a = M.selectClean(M.scanImages(list, s.proj)), b = M.selectClean(M.scanImages(list, s.proj));
  const ids = (x) => [...x.chosen].map((e) => e.ts + e.kind).sort();
  assert.deepStrictEqual(ids(a), ids(b));
  // s3 (last screenshot) precedes a click that changes the page, so it is not a reply shot.
  const shots = [...a.chosen].filter((e) => e.kind === "screenshot");
  assert.ok(shots.every((e) => e.replyShot));
  assert.ok(shots.some((e) => e.tu && e.tu.id === "s2") && !shots.some((e) => e.tu && e.tu.id === "s3"));
});

// =========================================================================================
// Existing text commands unchanged
// =========================================================================================
check("text: /handoff and /handoff clean still write .txt with image placeholders only", () => {
  const s = fresh();
  for (const p of ["/handoff", "/handoff all", "/handoff clean", "/handoff clean all"]) {
    const r = run(s, p);
    assert.ok(r.file.endsWith(".txt"), p);
    const t = r.body.toString("utf8");
    assert.ok(!t.includes("[[image") && !/base64,/.test(t), p);
    if (!/clean/.test(p)) assert.ok(t.includes("[image: image/png — not included]"), p);
    assert.ok(!/images are not redacted/i.test(r.reason), p);
    assert.strictEqual(r.trap, "");
  }
});

// =========================================================================================
// PDF
// =========================================================================================
const browser = M.findBrowser();
console.log("INFO  browser: " + (browser.file || browser.why));
if (!WIN && process.env.CI) {
  for (const d of ["/usr/bin", "/opt/google/chrome", "/Applications/Google Chrome.app/Contents/MacOS"]) for (const n of ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "chrome", "Google Chrome"]) {
    const p = path.join(d, n);
    try { const real = fs.realpathSync(p), st = fs.statSync(real); console.log(`INFO  ${p} -> ${real} uid=${st.uid} mode=${(st.mode & 0o7777).toString(8)}`); } catch {}
  }
}
check("browser: only standard install locations are trusted", () => {
  if (WIN) {
    for (const pf of ["E:\\repo", "C:\\Users\\x\\Program Files", "\\\\server\\Program Files", "C:\\Program Files\\..\\Users\\x", "Program Files"]) {
      assert.ok(!M.findBrowser({ ProgramFiles: pf, "ProgramFiles(x86)": pf, ProgramW6432: pf }, "win32").file, pf);
    }
  }
  assert.ok(!M.browserArgs("p", "o", "u").some((a) => /no-sandbox|disable-web-security|remote-debugging|allow-file-access-from-files|disable-gpu-sandbox|no-zygote/.test(a)));
  if (!browser.file) return "skip: " + browser.why;
});
const pdfSession = fresh();
const pdfRun = browser.file ? run(pdfSession, "/handoff pdf", { trap: false }) : null;
check("pdf: printed locally, searchable, with images and page numbers; temporary files removed", () => {
  if (!browser.file) return "skip: no browser";
  assert.strictEqual(pdfRun.r.status, 0, pdfRun.r.stderr);
  if (!pdfRun.file.endsWith(".pdf")) {
    if (process.env.CI) throw new Error("PDF not created: " + pdfRun.reason);
    return "skip: " + pdfRun.reason.split("\n").find((l) => /PDF was NOT/.test(l));
  }
  const b = pdfRun.body, s = b.toString("latin1");
  assert.ok(s.startsWith("%PDF-") && /%%EOF\s*$/.test(s.slice(-32)));
  assert.ok(/\/ToUnicode/.test(s), "searchable text");
  assert.ok((s.match(/\/Subtype\s*\/Image/g) || []).length >= 5, "images");
  // Actions and scripts can only be keys in the PDF's object dictionaries, never inside the
  // compressed bytes of page or image streams (random-looking data, where "/JS" or "/AA" turns up
  // by chance: about 1 in 4 random 3 MB blocks). So stream contents are left out, except object
  // streams (/ObjStm), which hold dictionaries: those are decompressed and scanned too.
  const ACTIVE = /\/JavaScript|\/JS\b|\/Launch|\/EmbeddedFile|\/OpenAction|\/AA\b|\/URI\s*\(http/;
  let dicts = "";
  const objStreams = [];
  let pos = 0;
  for (const m of s.matchAll(/stream\r?\n/g)) {
    if (m.index < pos) continue;
    const before = s.slice(pos, m.index);
    dicts += before;
    const end = s.indexOf("endstream", m.index);
    if (end < 0) break;
    const dict = before.slice(before.lastIndexOf("<<"));
    if (/\/Type\s*\/ObjStm/.test(dict)) objStreams.push(b.subarray(m.index + m[0].length, end));
    pos = end + "endstream".length;
  }
  dicts += s.slice(pos);
  for (const os of objStreams) { try { dicts += require("zlib").inflateSync(os).toString("latin1"); } catch { dicts += os.toString("latin1"); } }
  const hit = ACTIVE.exec(dicts);
  assert.ok(!hit, "no active PDF content" + (hit ? `: "${hit[0]}" in ${JSON.stringify(dicts.slice(Math.max(0, hit.index - 80), hit.index + 40))}` : ""));
  assert.ok(dicts.length > 1000 && /\/Type\s*\/Catalog/.test(dicts), "the PDF's dictionaries were found and scanned");
  assert.match(pdfRun.reason, /PDF printed with/);
  assert.match(pdfRun.reason, /images are not redacted/i);
  assert.deepStrictEqual(fs.readdirSync(pdfSession.tmp), ["claude"], "nothing left in the temporary folder: " + JSON.stringify(fs.readdirSync(pdfSession.tmp)));
});
check("pdf: clean pdf works too", () => {
  if (!browser.file) return "skip: no browser";
  const r = run(pdfSession, "/handoff clean pdf", { trap: false });
  if (!r.file.endsWith(".pdf")) return process.env.CI ? assert.fail(r.reason) : "skip: " + r.reason;
  assert.ok(r.body.toString("latin1", 0, 5) === "%PDF-");
});
check("pdf: no browser falls back to HTML and says so", () => {
  const s = fresh();
  const env = WIN ? { ProgramFiles: "C:\\Nowhere", "ProgramFiles(x86)": "C:\\Nowhere", ProgramW6432: "C:\\Nowhere" } : {};
  if (!WIN) return "skip: browser locations are fixed system folders on this platform";
  const stale = path.join(s.tmp, "handoff-html-Ab12Cd"), recent = path.join(s.tmp, "handoff-pdf-Xy34Zw");
  for (const d of [stale, recent]) { fs.mkdirSync(d); fs.writeFileSync(path.join(d, "export.html"), "x"); }
  const old = new Date(Date.now() - 3600000);
  // NTFS can apply a folder's pending write time after it was set: set it, wait, set it again.
  fs.utimesSync(stale, old, old);
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500);
  fs.utimesSync(stale, old, old);
  const canAge = fs.statSync(stale).mtimeMs < Date.now() - 1800000;
  const r = run(s, "/handoff pdf", { env: withoutVars(env, []), trap: true });
  assert.ok(fs.existsSync(recent), "recent temporary folder kept");
  const staleLeft = fs.existsSync(stale);
  if (canAge && staleLeft) {
    try {
      const st = fs.lstatSync(stale);
      console.log("INFO  stale lstat: dir=" + st.isDirectory() + " link=" + st.isSymbolicLink() + " uid=" + st.uid + " age_s=" + Math.round((Date.now() - st.mtimeMs) / 1000) + " getuid=" + typeof process.getuid + " listed=" + fs.readdirSync(s.tmp).join(","));
    } catch (e) { console.log("INFO  stale lstat failed: " + e.code); }
    let left = "?", err = "";
    try { left = JSON.stringify(fs.readdirSync(stale)); } catch (e) { left = e.code; }
    try { fs.rmSync(stale, { recursive: true, force: true }); err = "removed by the test process"; } catch (e) { err = e.code + " " + e.message; }
    console.log("INFO  stale folder left: contents " + left + "; " + err + "; node " + process.version);
  }
  if (canAge) assert.ok(!staleLeft, "stale temporary folder removed (mtime " + (fs.existsSync(stale) ? new Date(fs.statSync(stale).mtimeMs).toISOString() : "-") + ", tmp " + s.tmp + ")");
  assert.ok(r.file.endsWith(".html"), r.reason);
  assert.match(r.reason, /PDF was NOT created/);
  assert.strictEqual(r.trap, "", "no process started");
});

// Network: a local listener stands in for any server. With the real flags, a page that loads
// images from it (by address and by name) and the export itself must cause no connection at
// all; the same page printed without the two network flags must reach it (so the check
// works). The flags also cover the browser's own background requests: they need a host name
// or the proxy, and both are unresolvable.
const { watchProcess } = require("./fixtures/netwatch");
async function listenerHits(htmlText, { realFlags }) {
  const hits = [];
  const srv = net.createServer((c) => { c.once("data", (d) => hits.push(d.toString("latin1").split("\r\n")[0])); c.on("error", () => {}); setTimeout(() => c.destroy(), 50); });
  await new Promise((res) => srv.listen(0, "127.0.0.1", res));
  const port = srv.address().port;
  htmlText = htmlText.split("PORT").join(String(port));
  const work = fs.mkdtempSync(path.join(tmp, "net-"));
  const src = path.join(work, "page.html");
  fs.writeFileSync(src, htmlText);
  let args = M.browserArgs(path.join(work, "profile"), path.join(work, "out.pdf"), require("url").pathToFileURL(src).href);
  if (!realFlags) args = args.filter((a) => !/^--(?:proxy-server|proxy-bypass-list|host-resolver-rules)=/.test(a));
  // Same environment as a real export (allow-listed, temporary files in the work folder).
  const p = spawn(browser.file, args, { stdio: "ignore", windowsHide: true, env: M.browserEnv(process.env, work) });
  const t = setTimeout(() => p.kill("SIGKILL"), 60000);
  p.on("error", () => {});
  const os_ = await watchProcess(p);
  clearTimeout(t);
  await new Promise((res) => setTimeout(res, 500));
  srv.close();
  const ok = fs.existsSync(path.join(work, "out.pdf"));
  try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch {}
  return { hits, ok, remotes: os_.remotes, owners: os_.owners || [], osSupported: os_.supported };
}
const PROBE = '<!DOCTYPE html><p>probe</p><img src="http://127.0.0.1:PORT/a.png"><img src="http://localhost:PORT/b.png">';
check("pdf: the browser makes no network connection (control without the flags does)", async () => {
  if (!browser.file) return "skip: no browser";
  const control = await listenerHits(PROBE, { realFlags: false });
  if (!control.ok && !process.env.CI) return "skip: browser could not print here";
  assert.ok(control.hits.length >= 1, "control request not seen: " + JSON.stringify(control));
  const probe = await listenerHits(PROBE, { realFlags: true });
  assert.ok(probe.ok, "probe printed");
  assert.deepStrictEqual(probe.hits, [], "connections: " + probe.hits.join(", "));
  const exp = await listenerHits(html, { realFlags: true });
  assert.ok(exp.ok, "export printed");
  assert.deepStrictEqual(exp.hits, []);
  // OS level: any TCP connection the browser or its child processes open, to any host, by
  // any route (its own network stack or the operating system's).
  console.log("INFO  OS-level connection watch: " + (exp.osSupported ? "on" : "not available here") + "; non-loopback endpoints: " + JSON.stringify([...probe.remotes, ...exp.remotes]));
  if (exp.osSupported) {
    assert.deepStrictEqual(probe.remotes, [], "probe: remote connections (endpoint, process) " + probe.owners.join(", "));
    assert.deepStrictEqual(exp.remotes, [], "export: remote connections (endpoint, process) " + exp.owners.join(", "));
  }
});

Promise.all(pending).then(() => {
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch {}
  if (fail) { console.log(`\n${fail} media-test CHECK(S) FAILED`); process.exit(1); }
  console.log(`\nALL media-test CHECKS PASSED${skipped ? ` (${skipped} skipped)` : ""}`);
});
