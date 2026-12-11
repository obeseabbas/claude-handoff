// /handoff html and /handoff pdf — multimedia exports.
//
// Images come only from structured transcript records (image blocks in prompts and tool
// results) and, for files Claude presented with SendUserFile, from the presented file itself
// when it lies inside the project folder or this session's own scratchpad folder. Nothing is
// fetched from the network and no folder is searched for images.
//
// Every image is validated structurally (PNG, JPEG, GIF, WebP only; chunk/segment walk,
// dimensions, size) and its metadata is removed before it is embedded. Images are copied, never
// decoded or executed. The HTML is static: no scripts, no external resources, a restrictive
// Content Security Policy, and every piece of text is escaped.
//
// PDF: the HTML is printed by an already-installed Chromium-based browser, found only at fixed
// system paths, run headless with a new empty profile, extensions off and all network traffic
// made through its network stack sent to a closed local port (Microsoft Edge only on request).
// Its sandbox is never disabled.
"use strict";

const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const zlib = require("zlib");
const { spawnSync } = require("child_process");

// ---------------------------------------------------------------------------------------
// Limits
// ---------------------------------------------------------------------------------------

const LIMITS = {
  imageBytes: 20 * 1024 * 1024, // one image, decoded
  imageSide: 16384, // pixels, width or height
  imagePixels: 40 * 1000 * 1000, // width x height
  totalImageBytes: 150 * 1024 * 1024, // all embedded images, decoded (HTML base64 adds a third)
  images: 2000, // embedded images (unique)
  totalPixels: 400 * 1000 * 1000, // all embedded images, width x height (bounds the browser's decoding work)
  documentBytes: 256 * 1024 * 1024, // the final HTML file
  pdfInputBytes: 120 * 1024 * 1024, // larger HTML is not sent to the browser
  cleanScreenshots: 8, // clean mode: screenshots of the main conversation
  cleanAgentScreenshots: 8, // clean mode: screenshots from subagents (at most one each)
};

// ---------------------------------------------------------------------------------------
// Image validation and sanitising
// ---------------------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();
function crc32(buf) {
  if (typeof zlib.crc32 === "function") return zlib.crc32(buf) >>> 0;
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 255] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

class Invalid extends Error {}
const bad = (why) => { throw new Invalid(why); };

function checkDims(w, h) {
  if (!(w > 0 && h > 0)) bad("zero width or height");
  if (w > LIMITS.imageSide || h > LIMITS.imageSide) bad(`${w}x${h} exceeds ${LIMITS.imageSide} pixels per side`);
  if (w * h > LIMITS.imagePixels) bad(`${w}x${h} exceeds ${LIMITS.imagePixels / 1e6} megapixels`);
}

// PNG: every chunk is walked and its CRC checked. Kept: the chunks needed to display the
// image correctly (including colour and animation). Removed: text, EXIF, time and unknown
// ancillary chunks, and anything after IEND.
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_KEEP = new Set(["IHDR", "PLTE", "IDAT", "IEND", "tRNS", "gAMA", "cHRM", "sRGB", "iCCP", "sBIT", "pHYs", "bKGD", "hIST", "acTL", "fcTL", "fdAT", "cICP", "mDCv", "cLLi"]);
const PNG_DEPTHS = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };
function validatePng(buf) {
  if (buf.length < 8 + 25 + 12 || !buf.subarray(0, 8).equals(PNG_SIG)) bad("not a PNG");
  const keep = [PNG_SIG];
  let off = 8, w = 0, h = 0, idat = false, end = -1, removed = 0, n = 0;
  while (off + 12 <= buf.length) {
    const len = buf.readUInt32BE(off);
    if (len > 0x7fffffff || off + 12 + len > buf.length) bad("truncated PNG chunk");
    const type = buf.toString("latin1", off + 4, off + 8);
    if (!/^[A-Za-z]{4}$/.test(type)) bad("malformed PNG chunk type");
    if (crc32(buf.subarray(off + 4, off + 8 + len)) !== buf.readUInt32BE(off + 8 + len)) bad(`PNG chunk ${type} fails its checksum`);
    if (n === 0) {
      if (type !== "IHDR" || len !== 13) bad("PNG does not start with IHDR");
      w = buf.readUInt32BE(off + 8); h = buf.readUInt32BE(off + 12);
      const depth = buf[off + 16], ctype = buf[off + 17];
      if (!(PNG_DEPTHS[ctype] || []).includes(depth) || buf[off + 18] !== 0 || buf[off + 19] !== 0 || buf[off + 20] > 1) bad("invalid PNG header values");
      checkDims(w, h);
    } else if (type === "IHDR") bad("second IHDR");
    if (++n > 200000) bad("too many PNG chunks");
    const critical = type.charCodeAt(0) < 97;
    if (critical && !PNG_KEEP.has(type)) bad(`unknown critical PNG chunk ${type}`);
    if (type === "IDAT") idat = true;
    if (type === "fcTL") {
      // APNG frame: must lie inside the image.
      if (len < 26) bad("short APNG frame header");
      const fw = buf.readUInt32BE(off + 12), fh = buf.readUInt32BE(off + 16), fx = buf.readUInt32BE(off + 20), fy = buf.readUInt32BE(off + 24);
      if (!fw || !fh || fx + fw > w || fy + fh > h) bad("APNG frame outside the image");
    }
    if (PNG_KEEP.has(type)) keep.push(buf.subarray(off, off + 12 + len)); else removed++;
    off += 12 + len;
    if (type === "IEND") { end = off; break; }
  }
  if (end < 0) bad("PNG has no IEND");
  if (!idat) bad("PNG has no image data");
  return { mime: "image/png", ext: "png", width: w, height: h, data: Buffer.concat(keep), removedMeta: removed, trailing: buf.length - end };
}

// JPEG: segments are walked to the end-of-image marker, entropy-coded data is skipped by its
// marker rules. Kept: tables, frame/scan headers, JFIF, ICC profile and Adobe colour segments,
// and the EXIF orientation (rewritten as a minimal EXIF block). Removed: all other EXIF/XMP
// and APPn segments, comments, and anything after EOI.
const SOF = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
const JPEG_DECODE = new Set([0xc4, 0xcc, 0xdb, 0xdd, 0xda]); // DHT, DAC, DQT, DRI, SOS
function exifOrientation(seg) {
  // seg = APP1 payload starting with "Exif\0\0"
  const t = seg.subarray(6);
  if (t.length < 8) return 0;
  const le = t.toString("latin1", 0, 2) === "II";
  if (!le && t.toString("latin1", 0, 2) !== "MM") return 0;
  const u16 = (o) => (o + 2 <= t.length ? (le ? t.readUInt16LE(o) : t.readUInt16BE(o)) : -1);
  const u32 = (o) => (o + 4 <= t.length ? (le ? t.readUInt32LE(o) : t.readUInt32BE(o)) : -1);
  if (u16(2) !== 42) return 0;
  const ifd = u32(4);
  const count = u16(ifd);
  if (ifd < 8 || count < 0 || count > 1000) return 0;
  for (let i = 0; i < count; i++) {
    const e = ifd + 2 + i * 12;
    if (u16(e) === 0x0112 && u16(e + 2) === 3) { const v = u16(e + 8); return v >= 1 && v <= 8 ? v : 0; }
  }
  return 0;
}
function minimalExif(orientation) {
  const body = Buffer.from([0x45, 0x78, 0x69, 0x66, 0, 0, 0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0, 0, 0, 0, 0]);
  const head = Buffer.from([0xff, 0xe1, 0, 0]);
  head.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([head, body]);
}
function validateJpeg(buf) {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) bad("not a JPEG");
  const keep = [buf.subarray(0, 2)];
  let off = 2, w = 0, h = 0, sof = false, end = -1, removed = 0, segs = 0;
  while (off < buf.length) {
    if (buf[off] !== 0xff) bad("malformed JPEG marker");
    while (off + 1 < buf.length && buf[off + 1] === 0xff) off++; // fill bytes
    if (off + 1 >= buf.length) bad("truncated JPEG");
    const m = buf[off + 1];
    if (m === 0xd9) { keep.push(Buffer.from([0xff, 0xd9])); end = off + 2; break; }
    if (m === 0x00 || (m >= 0xd0 && m <= 0xd8) || m === 0x01) bad("unexpected JPEG marker");
    if (off + 4 > buf.length) bad("truncated JPEG segment");
    const len = buf.readUInt16BE(off + 2);
    if (len < 2 || off + 2 + len > buf.length) bad("truncated JPEG segment");
    if (++segs > 10000) bad("too many JPEG segments");
    const seg = buf.subarray(off, off + 2 + len);
    const payload = buf.subarray(off + 4, off + 2 + len);
    if (SOF.has(m)) {
      if (len < 8) bad("short JPEG frame header");
      h = payload.readUInt16BE(1); w = payload.readUInt16BE(3);
      const nc = payload[5];
      if (![1, 3, 4].includes(nc) || ![8, 12, 16].includes(payload[0])) bad("invalid JPEG frame header");
      checkDims(w, h);
      sof = true;
    }
    let keepSeg = true;
    if (m >= 0xe0 && m <= 0xef) {
      const id = payload.toString("latin1", 0, 12);
      if (m === 0xe0) {
        // JFIF is kept without its thumbnail (a thumbnail can show an uncropped original);
        // JFXX (thumbnail only) is removed.
        keepSeg = false;
        if (/^JFIF\0/.test(id) && payload.length >= 14) {
          const j = Buffer.from(seg.subarray(0, 18));
          j.writeUInt16BE(16, 2); j[16] = 0; j[17] = 0;
          keep.push(j);
          if (payload.length > 14) removed++;
          off += 2 + len;
          continue;
        }
      }
      else if (m === 0xe1) {
        keepSeg = false;
        const o = id.startsWith("Exif\0\0") ? exifOrientation(payload) : 0;
        const minimal = o > 1 ? minimalExif(o) : null;
        if (minimal && minimal.equals(seg)) keepSeg = true; // already only the orientation
        else if (minimal) keep.push(minimal);
      } else if (m === 0xe2) keepSeg = id.startsWith("ICC_PROFILE\0");
      else if (m === 0xee) keepSeg = id.startsWith("Adobe");
      else keepSeg = false;
    } else if (m === 0xfe) keepSeg = false; // comment
    // Anything else is kept only if it is needed to decode the image (frame headers, tables,
    // restart interval, scans); extension and reserved segments are removed.
    else keepSeg = SOF.has(m) || JPEG_DECODE.has(m);
    if (m === 0xee && keepSeg && len !== 14) keepSeg = false; // Adobe APP14 has a fixed size
    if (keepSeg) keep.push(seg); else removed++;
    off += 2 + len;
    if (m === 0xda) {
      if (!sof) bad("JPEG scan before frame header");
      // Entropy-coded data: runs to the next marker that is not a stuffed byte or restart.
      let p = off;
      for (;;) {
        p = buf.indexOf(0xff, p);
        if (p < 0 || p + 1 >= buf.length) bad("truncated JPEG scan");
        const x = buf[p + 1];
        if (x === 0x00 || (x >= 0xd0 && x <= 0xd7)) { p += 2; continue; }
        if (x === 0xff) { p += 1; continue; }
        break;
      }
      keep.push(buf.subarray(off, p));
      off = p;
    }
  }
  if (end < 0) bad("JPEG has no end marker");
  if (!sof) bad("JPEG has no frame header");
  return { mime: "image/jpeg", ext: "jpg", width: w, height: h, data: Buffer.concat(keep), removedMeta: removed, trailing: buf.length - end };
}

// GIF: blocks are walked to the trailer; every frame must lie inside the logical screen.
// Removed: comments, plain-text extensions, application extensions other than the looping
// ones, and anything after the trailer.
function validateGif(buf) {
  const sig = buf.toString("latin1", 0, 6);
  if (buf.length < 14 || (sig !== "GIF87a" && sig !== "GIF89a")) bad("not a GIF");
  const w = buf.readUInt16LE(6), h = buf.readUInt16LE(8);
  checkDims(w, h);
  let off = 13 + (buf[10] & 0x80 ? 3 * (1 << ((buf[10] & 7) + 1)) : 0);
  if (off > buf.length) bad("truncated GIF colour table");
  const keep = [buf.subarray(0, off)];
  let frames = 0, removed = 0, end = -1;
  const subBlocks = (p) => {
    for (;;) {
      if (p >= buf.length) bad("truncated GIF data");
      const n = buf[p];
      p += 1 + n;
      if (n === 0) return p;
    }
  };
  while (off < buf.length) {
    const b = buf[off];
    if (b === 0x3b) { keep.push(buf.subarray(off, off + 1)); end = off + 1; break; }
    if (b === 0x21) {
      if (off + 2 > buf.length) bad("truncated GIF extension");
      const label = buf[off + 1];
      const next = subBlocks(off + 2);
      let k = label === 0xf9; // graphic control; plain text (0x01) can hide text, so it is removed
      if (label === 0xff && buf[off + 2] === 11 && /^(NETSCAPE2\.0|ANIMEXTS1\.0)$/.test(buf.toString("latin1", off + 3, off + 14))) {
        // Looping extension: rebuilt with only its loop count, so extra sub-blocks cannot carry data.
        const p = off + 14;
        if (p + 4 <= next && buf[p] === 3 && buf[p + 1] === 1) {
          const loop = Buffer.concat([buf.subarray(off, off + 14), Buffer.from([3, 1, buf[p + 2], buf[p + 3], 0])]);
          keep.push(loop);
          if (!loop.equals(buf.subarray(off, next))) removed++;
        } else removed++;
        off = next;
        continue;
      }
      if (k) keep.push(buf.subarray(off, next)); else removed++;
      off = next;
    } else if (b === 0x2c) {
      if (off + 11 > buf.length) bad("truncated GIF image descriptor");
      const fx = buf.readUInt16LE(off + 1), fy = buf.readUInt16LE(off + 3), fw = buf.readUInt16LE(off + 5), fh = buf.readUInt16LE(off + 7);
      if (!fw || !fh || fx + fw > w || fy + fh > h) bad("GIF frame outside the image");
      const lf = buf[off + 9];
      let p = off + 10 + (lf & 0x80 ? 3 * (1 << ((lf & 7) + 1)) : 0);
      if (p >= buf.length) bad("truncated GIF image");
      if (buf[p] < 2 || buf[p] > 12) bad("invalid GIF code size");
      p = subBlocks(p + 1);
      if (++frames > 2000) bad("too many GIF frames");
      keep.push(buf.subarray(off, p));
      off = p;
    } else bad("malformed GIF block");
  }
  if (end < 0) bad("GIF has no trailer");
  if (!frames) bad("GIF has no image");
  return { mime: "image/gif", ext: "gif", width: w, height: h, data: Buffer.concat(keep), removedMeta: removed, trailing: buf.length - end };
}

// WebP: RIFF chunks are walked. Removed: EXIF and XMP chunks (and their flags), unknown
// chunks, and anything after the RIFF container.
function validateWebp(buf) {
  if (buf.length < 20 || buf.toString("latin1", 0, 4) !== "RIFF" || buf.toString("latin1", 8, 12) !== "WEBP") bad("not a WebP");
  const riffEnd = 8 + buf.readUInt32LE(4);
  if (riffEnd > buf.length || riffEnd < 20) bad("truncated WebP");
  const chunks = [];
  let off = 12;
  while (off + 8 <= riffEnd) {
    const id = buf.toString("latin1", off, off + 4), len = buf.readUInt32LE(off + 4);
    const next = off + 8 + len + (len & 1);
    if (off + 8 + len > riffEnd) bad("truncated WebP chunk");
    chunks.push({ id, off, len, data: buf.subarray(off + 8, off + 8 + len), raw: buf.subarray(off, Math.min(next, riffEnd)) });
    if (chunks.length > 100000) bad("too many WebP chunks");
    off = next;
  }
  if (!chunks.length) bad("empty WebP");
  let w, h, removed = 0;
  const first = chunks[0];
  const keep = [];
  if (first.id === "VP8 ") {
    const d = first.data;
    if (d.length < 10 || d[3] !== 0x9d || d[4] !== 0x01 || d[5] !== 0x2a) bad("invalid WebP VP8 header");
    w = d.readUInt16LE(6) & 0x3fff; h = d.readUInt16LE(8) & 0x3fff;
    keep.push(first.raw);
  } else if (first.id === "VP8L") {
    const d = first.data;
    if (d.length < 5 || d[0] !== 0x2f) bad("invalid WebP VP8L header");
    const bits = d.readUInt32LE(1);
    w = (bits & 0x3fff) + 1; h = ((bits >>> 14) & 0x3fff) + 1;
    keep.push(first.raw);
  } else if (first.id === "VP8X") {
    const d = Buffer.from(first.data);
    if (d.length < 10) bad("invalid WebP VP8X header");
    w = 1 + d.readUIntLE(4, 3); h = 1 + d.readUIntLE(7, 3);
    d[0] &= ~0x0c; // EXIF and XMP flags: those chunks are removed
    const hdr = Buffer.alloc(8); hdr.write("VP8X", 0, "latin1"); hdr.writeUInt32LE(d.length, 4);
    keep.push(Buffer.concat([hdr, d, d.length & 1 ? Buffer.alloc(1) : Buffer.alloc(0)]));
    let image = false;
    for (const c of chunks.slice(1)) {
      if (c.id === "ANMF") {
        if (c.data.length < 16) bad("short WebP frame header");
        const fx = 2 * c.data.readUIntLE(0, 3), fy = 2 * c.data.readUIntLE(3, 3), fw = 1 + c.data.readUIntLE(6, 3), fh = 1 + c.data.readUIntLE(9, 3);
        if (fx + fw > w || fy + fh > h) bad("WebP frame outside the image");
      }
      if (["ICCP", "ANIM", "ANMF", "ALPH", "VP8 ", "VP8L"].includes(c.id)) { keep.push(c.raw); if (c.id !== "ICCP" && c.id !== "ANIM" && c.id !== "ALPH") image = true; } else removed++;
    }
    if (!image) bad("WebP has no image data");
  } else bad("invalid WebP first chunk");
  checkDims(w, h);
  const body = Buffer.concat(keep);
  const head = Buffer.alloc(12); head.write("RIFF", 0, "latin1"); head.writeUInt32LE(body.length + 4, 4); head.write("WEBP", 8, "latin1");
  return { mime: "image/webp", ext: "webp", width: w, height: h, data: Buffer.concat([head, body]), removedMeta: removed, trailing: buf.length - riffEnd };
}

// Returns { ok: true, mime, ext, width, height, data, removedMeta, trailing } or { ok: false, why }.
// The format is decided by the file's own bytes, never by a declared type or file name.
function validateImage(buf) {
  try {
    if (!Buffer.isBuffer(buf) || !buf.length) bad("empty");
    if (buf.length > LIMITS.imageBytes) bad(`larger than the ${LIMITS.imageBytes / 1048576} MB limit`);
    let r;
    if (buf[0] === 0x89 && buf[1] === 0x50) r = validatePng(buf);
    else if (buf[0] === 0xff && buf[1] === 0xd8) r = validateJpeg(buf);
    else if (buf.toString("latin1", 0, 3) === "GIF") r = validateGif(buf);
    else if (buf.toString("latin1", 0, 4) === "RIFF") r = validateWebp(buf);
    else bad("not a PNG, JPEG, GIF or WebP image");
    return { ok: true, ...r };
  } catch (err) {
    if (err instanceof Invalid) return { ok: false, why: err.message };
    return { ok: false, why: "could not be parsed" };
  }
}

// Base64 from a transcript block: length is checked before decoding.
function decodeBase64(s) {
  if (typeof s !== "string") return { why: "no image data" };
  if (s.length > Math.ceil(LIMITS.imageBytes / 3) * 4 + 8) return { why: `larger than the ${LIMITS.imageBytes / 1048576} MB limit` };
  return { buf: Buffer.from(s, "base64") };
}

// ---------------------------------------------------------------------------------------
// Session scratchpad folders
// ---------------------------------------------------------------------------------------
// Claude Code gives each session a scratchpad folder under <temp>/claude: either
// s/<12 digits>/scratchpad, where the digits are derived from the session id (first 16 hex
// digits of its SHA-256, as a number, modulo 10^12), or <project>/<session id>/scratchpad.
// This layout is not documented; when it does not match, presented files there are reported
// as unavailable. Only folders derived from session ids are allowed, never a path taken from
// the transcript.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function scratchpadDirs(sessionIds, tmp = os.tmpdir()) {
  const out = [];
  const base = path.join(tmp, "claude");
  // On macOS and Linux the temporary folder may be shared: the folders must belong to this
  // user and not be writable by others.
  const uid = typeof process.getuid === "function" ? process.getuid() : null;
  const owned = (st) => uid === null || (st.uid === uid && !(st.mode & 0o022));
  const realBase = (() => { try { const st = fs.lstatSync(base); if (!st.isDirectory() || st.isSymbolicLink() || !owned(st)) return null; return fs.realpathSync.native(base); } catch { return null; } })();
  if (!realBase) return out;
  const ok = (d) => {
    try {
      const st = fs.lstatSync(d);
      if (!st.isDirectory() || st.isSymbolicLink() || !owned(st)) return null;
      const real = fs.realpathSync.native(d);
      const r = path.relative(realBase, real);
      return r && !r.startsWith("..") && !path.isAbsolute(r) ? real : null;
    } catch { return null; }
  };
  let children = null;
  for (const id of new Set(sessionIds)) {
    if (!UUID_RE.test(String(id))) continue;
    const digits = (BigInt("0x" + crypto.createHash("sha256").update(String(id)).digest("hex").slice(0, 16)) % 10n ** 12n).toString().padStart(12, "0");
    const short = ok(path.join(base, "s", digits, "scratchpad"));
    if (short) out.push(short);
    if (children === null) { try { children = fs.readdirSync(base, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).slice(0, 5000); } catch { children = []; } }
    for (const c of children) {
      if (c === "s") continue;
      const long = ok(path.join(base, c, String(id), "scratchpad"));
      if (long) out.push(long);
    }
  }
  return [...new Set(out)];
}

// ---------------------------------------------------------------------------------------
// Classifying tool calls and images
// ---------------------------------------------------------------------------------------

const shortTool = (name) => String(name || "").replace(/^mcp__([^_]+(?:_[^_]+)*?)__/, (s, srv) => `${srv.replace(/^[0-9a-f]{8}-[0-9a-f-]{27}$/i, "mcp")}: `);
const READ_ONLY_ACTIONS = new Set(["screenshot", "zoom", "wait", "cursor_position"]);
const READ_ONLY_TOOL = /(?:^|__)(?:read_page|get_page_text|find|tabs_context(?:_mcp)?|read_console_messages|read_network_requests|preview_logs|preview_list|screenshot|zoom|cursor_position|app_screenshot|app_zoom|app_ax_find|app_list_windows|list_[a-z_]+|get_[a-z_]+|read_[a-z_]+|search_[a-z_]+)$/;
const NEUTRAL_TOOL = /^(?:Read|Grep|Glob|TodoWrite|ToolSearch|WebSearch|SendUserFile|AskUserQuestion|mcp__ccd_turn__\w+|mcp__ccd_view__\w+)$/;
function actionReadOnly(a) {
  if (!a || typeof a !== "object") return false;
  const act = a.action !== undefined ? a.action : a.input && a.input.action;
  const name = a.name || "";
  if (act !== undefined) return READ_ONLY_ACTIONS.has(String(act));
  return READ_ONLY_TOOL.test(name);
}
// Whether a tool call may change what is on screen (anything not known to be read-only).
function changesState(tu) {
  if (!tu) return false;
  const name = String(tu.name || "");
  if (NEUTRAL_TOOL.test(name) || READ_ONLY_TOOL.test(name)) return false;
  const i = tu.input || {};
  if (Array.isArray(i.actions)) return !i.actions.every(actionReadOnly);
  if (i.action !== undefined) return !READ_ONLY_ACTIONS.has(String(i.action));
  return true;
}
// In a batch, the last image reflects the final state only if no state-changing action
// follows the last screenshot action.
function batchEndsWithScreenshot(tu) {
  const acts = tu && tu.input && Array.isArray(tu.input.actions) ? tu.input.actions : null;
  if (!acts) return true;
  let lastShot = -1, lastChange = -1;
  acts.forEach((a, i) => { if (actionReadOnly(a)) { const act = a.action || (a.input && a.input.action) || a.name; if (/screenshot|zoom/.test(String(act))) lastShot = i; } else lastChange = i; });
  return lastShot > lastChange;
}

const resolveIn = (cwd, p) => (typeof p === "string" && p ? path.resolve(cwd || ".", p) : null);
const keyOf = (p) => (process.platform === "win32" || process.platform === "darwin" ? p.toLowerCase() : p);

// Image events of one transcript (main range or one subagent), in order.
function scanImages(list, cwd) {
  const toolUses = new Map();
  const events = [];
  const changes = new Map(); // path key -> [position]
  let pos = 0;
  const change = (p, at) => { if (!p) return; const k = keyOf(p); if (!changes.has(k)) changes.set(k, []); changes.get(k).push(at); };
  for (const e of list) {
    pos++;
    const ecwd = e.cwd || cwd;
    if (e.type === "assistant" && e.message && Array.isArray(e.message.content)) {
      for (const b of e.message.content) {
        if (!b) continue;
        if (b.type === "tool_use") { toolUses.set(b.id, { tu: b, cwd: ecwd }); events.push({ type: "action", pos, changing: changesState(b), tu: b }); }
        else if (b.type === "text" && b.text && b.text.trim()) events.push({ type: "text", pos });
      }
      continue;
    }
    if (e.type === "attachment" && e.attachment && e.attachment.type === "queued_command" && Array.isArray(e.attachment.prompt)) {
      e.attachment.prompt.forEach((b) => { if (b && b.type === "image") events.push({ type: "image", kind: "user", block: b, entry: e, pos, ts: e.timestamp }); });
      continue;
    }
    if (e.type !== "user" || !e.message) continue;
    const c = e.message.content;
    if (!Array.isArray(c)) continue;
    const isResult = c.some((b) => b && b.type === "tool_result");
    if (!isResult) {
      if (e.isMeta && !(e.origin && e.origin.kind === "peer")) continue;
      c.forEach((b) => { if (b && b.type === "image") events.push({ type: "image", kind: "user", block: b, entry: e, pos, ts: e.timestamp }); });
      continue;
    }
    for (const b of c) {
      if (!b || b.type !== "tool_result") continue;
      const t = toolUses.get(b.tool_use_id);
      const tu = t && t.tu;
      const name = tu ? tu.name : "";
      if (!b.is_error && tu) {
        const i = tu.input || {};
        if (/^(Write|Edit|MultiEdit|NotebookEdit)$/.test(name)) change(resolveIn(t.cwd, i.file_path || i.notebook_path), pos);
      }
      const r = e.toolUseResult;
      if (r && r.bashEditDiff && Array.isArray(r.bashEditDiff.changedFiles)) for (const f of r.bashEditDiff.changedFiles) change(resolveIn(ecwd, f), pos);
      const imgs = Array.isArray(b.content) ? b.content.filter((x) => x && x.type === "image") : [];
      imgs.forEach((img, n) => {
        if (name === "Read") {
          const p = resolveIn(t.cwd, tu.input && tu.input.file_path);
          const dims = r && r.type === "image" && r.file && r.file.dimensions;
          events.push({ type: "image", kind: "viewed", block: img, entry: e, pos, ts: e.timestamp, tool: name, path: p, dims, last: n === imgs.length - 1 });
        } else {
          events.push({ type: "image", kind: "screenshot", block: img, entry: e, pos, ts: e.timestamp, tool: name, tu, last: n === imgs.length - 1 });
        }
      });
      if (name === "SendUserFile" && r && Array.isArray(r.attachments)) {
        for (const a of r.attachments) {
          if (!a || typeof a.path !== "string") continue;
          if (a.isImage === true || /^image\/(png|jpeg|gif|webp)$/i.test(String(a.media_type || ""))) {
            events.push({ type: "image", kind: "presented", entry: e, pos, ts: e.timestamp, tool: name, path: resolveIn(ecwd, a.path), size: typeof a.size === "number" ? a.size : null, media: a.media_type });
          } else if (/^image\/svg/i.test(String(a.media_type || "")) || /\.svg$/i.test(a.path)) {
            events.push({ type: "image", kind: "presented-unsupported", entry: e, pos, ts: e.timestamp, tool: name, path: resolveIn(ecwd, a.path), why: "SVG is not embedded (it can contain scripts)" });
          }
        }
      }
      if (b.content && Array.isArray(b.content)) for (const x of b.content) if (x && x.type === "document") events.push({ type: "document", entry: e, pos, ts: e.timestamp, tool: name, path: tu && resolveIn(t.cwd, tu.input && tu.input.file_path) });
    }
  }
  return { events, changes };
}

// Clean mode: which images to include, by fixed rules:
//  - images you provided, and images Claude presented to you (SendUserFile);
//  - final visual deliverables: the last view (Read) of an image file that was created or
//    changed in this range, made after its last change;
//  - screenshots showing the state Claude was looking at when it replied: for each reply, the
//    last screenshot since the previous reply, if no state-changing tool call came after it
//    (at most LIMITS.cleanScreenshots, the latest ones);
//  - for each subagent: its presented images and deliverables, and the screenshot behind its
//    final report under the same rule (at most one per subagent).
function selectClean(scan, { agent = false } = {}) {
  const { events, changes } = scan;
  const chosen = new Set();
  for (const ev of events) if (ev.type === "image" && (ev.kind === "user" || ev.kind === "presented" || ev.kind === "presented-unsupported")) chosen.add(ev);
  // Deliverables
  const lastView = new Map();
  for (const ev of events) {
    if (ev.type !== "image" || ev.kind !== "viewed" || !ev.path) continue;
    const ch = changes.get(keyOf(ev.path));
    if (!ch || !ch.length) continue;
    if (ev.pos <= Math.max(...ch)) continue; // viewed before its last change
    lastView.set(keyOf(ev.path), ev);
  }
  for (const ev of lastView.values()) { ev.deliverable = true; chosen.add(ev); }
  // Screenshots behind replies
  const shots = [];
  let pending = null;
  const texts = events.filter((e) => e.type === "text");
  for (const ev of events) {
    if (ev.type === "image" && ev.kind === "screenshot" && ev.last) pending = ev.tu && !batchEndsWithScreenshot(ev.tu) ? null : ev;
    else if (ev.type === "action" && ev.changing) {
      // The call that produced a pending screenshot comes before it, so only later calls count.
      if (pending && ev.pos > pending.pos) pending = null;
    } else if (ev.type === "text") {
      if (pending && (!agent || ev === texts[texts.length - 1])) { pending.replyShot = true; shots.push(pending); }
      pending = null;
    }
  }
  const limit = agent ? 1 : LIMITS.cleanScreenshots;
  for (const s of shots.slice(-limit)) chosen.add(s);
  const all = events.filter((e) => e.type === "image");
  const omitted = { screenshots: 0, viewed: 0 };
  for (const e of all) if (!chosen.has(e)) { if (e.kind === "screenshot") omitted.screenshots++; else if (e.kind === "viewed") omitted.viewed++; }
  return { chosen, omitted };
}

// ---------------------------------------------------------------------------------------
// Collector: image records and their marker lines
// ---------------------------------------------------------------------------------------
// While the text export is built, each image becomes one marker line "[[image N]] caption"
// ending with the export's random tag, so it passes through redaction like any marker and
// cannot be imitated by content. The HTML writer replaces it with the image.

const KIND_LABEL = {
  user: "Image provided by the user",
  presented: "Image presented by Claude",
  "presented-unsupported": "File presented by Claude",
  viewed: "Image file viewed by Claude",
  deliverable: "Final visual deliverable",
  screenshot: "Screenshot",
};

function createCollector({ tag, oneLine, cwd, sessionIds, readUnder, readIndex, refused = () => null }) {
  const records = [];
  const roots = [cwd, ...scratchpadDirs(sessionIds)].filter(Boolean);
  function marker(ev, { agent = null, depth = 0 } = {}) {
    const n = records.length + 1;
    let kind = ev.kind === "viewed" && ev.deliverable ? "deliverable" : ev.kind;
    let label = KIND_LABEL[kind] || "Image";
    if (kind === "screenshot" && ev.replyShot) label = "Screenshot (state shown when Claude replied)";
    const who = agent ? ` · subagent ${agent}` : depth ? " · subagent" : "";
    const parts = [label + who];
    if (ev.tool && !/^presented/.test(kind)) parts.push(`via ${shortTool(ev.tool)}`);
    if (ev.path) parts.push(ev.path);
    if (ev.ts) parts.push(ev.ts);
    records.push({ n, ev, kind, agent: agent || (depth ? "subagent" : null) });
    return oneLine(`[[image ${n}]] ${parts.join(" · ")}`) + tag;
  }
  function documentNote(ev) {
    return `[PDF document${ev.path ? " " + ev.path : ""} — not embedded: documents are not included in multimedia exports]`;
  }
  // Bytes for a record: { buf, provenance } or { why }.
  function source(rec) {
    const ev = rec.ev;
    if (ev.kind === "presented-unsupported") return { why: ev.why };
    const no = ev.path && refused(ev.path);
    if (no) return { why: no };
    if (ev.block) {
      const s = ev.block.source || {};
      if (s.type !== "base64") return { why: s.type === "url" ? "only a web address was recorded (never fetched)" : "no image data recorded" };
      const d = decodeBase64(s.data);
      if (d.why) return d;
      let prov = "stored in the transcript";
      if (ev.kind === "viewed" && ev.dims && ev.dims.originalWidth && (ev.dims.originalWidth !== ev.dims.displayWidth || ev.dims.originalHeight !== ev.dims.displayHeight))
        prov = `as Claude saw it (downscaled from ${ev.dims.originalWidth}x${ev.dims.originalHeight})`;
      else if (ev.kind === "viewed") prov = "as Claude saw it (may be re-encoded)";
      return { buf: d.buf, provenance: prov };
    }
    if (ev.kind === "presented") {
      // Prefer the image bytes Claude itself viewed (Read) of this exact file, if it was not
      // changed between that view and the presentation.
      const hit = readIndex && readIndex(ev.path, ev.ts);
      if (hit) {
        const d = decodeBase64(hit.block.source && hit.block.source.data);
        if (d.buf) return { buf: d.buf, provenance: `as Claude viewed this file with Read at ${hit.ts}${hit.resized ? " (downscaled)" : ""}` };
      }
      const r = readUnder(ev.path, roots);
      if (!r || r.note) return { why: r ? r.note.replace(/^\[|\]$/g, "") : "not a regular file" };
      const same = ev.size === null ? "" : r.buf.length === ev.size ? "; same size as when presented, which does not prove it is unchanged" : "; its size differs from when it was presented";
      return { buf: r.buf, provenance: `current file on disk at export time, not stored in the transcript${same}` };
    }
    return { why: "no image data" };
  }
  return { marker, documentNote, records, source, roots };
}

// Index of Read views of image files across the given transcripts: path -> [{ts, block, resized}],
// minus views followed by a recorded change before the asked time.
function buildReadIndex(lists, cwd) {
  const views = new Map(), changes = new Map();
  for (const list of lists) {
    const toolUses = new Map();
    for (const e of list) {
      const ecwd = e.cwd || cwd;
      if (e.type === "assistant" && e.message && Array.isArray(e.message.content)) {
        for (const b of e.message.content) if (b && b.type === "tool_use") toolUses.set(b.id, { tu: b, cwd: ecwd });
        continue;
      }
      if (e.type !== "user" || !e.message || !Array.isArray(e.message.content)) continue;
      const r = e.toolUseResult;
      const ch = (p) => { if (!p) return; const k = keyOf(p); if (!changes.has(k)) changes.set(k, []); changes.get(k).push(String(e.timestamp || "")); };
      if (r && r.bashEditDiff && Array.isArray(r.bashEditDiff.changedFiles)) for (const f of r.bashEditDiff.changedFiles) ch(resolveIn(ecwd, f));
      for (const b of e.message.content) {
        if (!b || b.type !== "tool_result") continue;
        const t = toolUses.get(b.tool_use_id);
        if (!t || b.is_error) continue;
        const i = t.tu.input || {};
        if (/^(Write|Edit|MultiEdit|NotebookEdit)$/.test(t.tu.name)) ch(resolveIn(t.cwd, i.file_path || i.notebook_path));
        if (t.tu.name !== "Read" || !Array.isArray(b.content)) continue;
        const img = b.content.find((x) => x && x.type === "image" && x.source && x.source.type === "base64");
        const p = resolveIn(t.cwd, i.file_path);
        if (!img || !p) continue;
        const d = r && r.file && r.file.dimensions;
        const k = keyOf(p);
        if (!views.has(k)) views.set(k, []);
        views.get(k).push({ ts: String(e.timestamp || ""), block: img, resized: !!(d && d.originalWidth && (d.originalWidth !== d.displayWidth || d.originalHeight !== d.displayHeight)) });
      }
    }
  }
  return (p, ts) => {
    if (!p) return null;
    const k = keyOf(p);
    const at = String(ts || "￿");
    const v = (views.get(k) || []).filter((x) => x.ts <= at).pop();
    if (!v) return null;
    if ((changes.get(k) || []).some((c) => c > v.ts && c <= at)) return null; // changed after that view
    return v;
  };
}

// ---------------------------------------------------------------------------------------
// HTML
// ---------------------------------------------------------------------------------------

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const CSS = `
:root{color-scheme:light}
*{box-sizing:border-box}
body{margin:0;background:#f6f7f9;color:#1d2330;font:15px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,"Noto Sans","Helvetica Neue",Arial,"Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif}
main{max-width:980px;margin:0 auto;padding:28px 24px 64px;background:#fff;min-height:100vh}
h1{font-size:22px;margin:0 0 6px}
.warn{border:1px solid #e3b341;background:#fff8e1;border-radius:6px;padding:10px 14px;margin:14px 0 22px;font-size:14px}
.meta,.code,.tool pre{font:12.5px/1.5 ui-monospace,"Cascadia Mono",Consolas,"SF Mono",Menlo,"DejaVu Sans Mono","Noto Sans Mono",monospace}
pre{white-space:pre-wrap;overflow-wrap:anywhere;margin:0}
.meta{background:#f3f4f6;border-radius:6px;padding:12px 14px;color:#374151;font-size:11px}
.part{font-size:13px;letter-spacing:.06em;text-transform:uppercase;color:#4b5563;border-bottom:2px solid #d1d5db;margin:36px 0 10px;padding-bottom:4px}
section{margin:14px 0;padding:10px 14px;border-radius:6px;border-left:4px solid #d1d5db;background:#fafafa}
section>h2{font-size:12.5px;font-weight:600;color:#4b5563;margin:0 0 6px;overflow-wrap:anywhere}
section>h2 time{font-weight:400;color:#6b7280;margin-left:8px}
.user{border-left-color:#2563eb;background:#f1f6ff}
.assistant{border-left-color:#10b981;background:#f3fbf7}
.tool{border-left-color:#9ca3af;background:#f7f7f8}
.tool pre{color:#374151}
.system{border-left-color:#a78bfa;background:#f8f6ff}
.visual{border-left-color:#f59e0b;background:#fffdf7}
.prose{white-space:pre-wrap;overflow-wrap:anywhere}
.code{background:#f3f4f6;border-radius:4px;padding:8px 10px;margin:6px 0}
.agent{margin:18px 0 18px 18px;padding-left:12px;border-left:3px dashed #c4b5fd}
.agent>.part{border-bottom-color:#c4b5fd;color:#6d28d9}
.event{color:#4b5563;font-size:13.5px;margin:4px 0}
figure{margin:12px 0;padding:10px;border:1px solid #e5e7eb;border-radius:6px;background:#fff;break-inside:avoid;page-break-inside:avoid}
figure img{display:block;max-width:100%;height:auto;margin:0 auto}
figcaption{font-size:12.5px;color:#4b5563;margin-top:8px;overflow-wrap:anywhere}
figcaption b{color:#1f2937}
.imgnote{font-size:13px;color:#92400e;background:#fffbeb;border:1px dashed #f59e0b;border-radius:6px;padding:6px 10px;margin:8px 0}
.imgref{font-size:13px;color:#4b5563;margin:8px 0}
footer{margin-top:40px;font-size:12px;color:#6b7280}
.summary{margin-top:28px;font-size:13px;color:#374151;border-top:1px solid #e5e7eb;padding-top:10px}
@page{size:A4;margin:14mm 12mm 16mm;@bottom-center{content:"Page " counter(page) " of " counter(pages);font:9pt system-ui,sans-serif;color:#6b7280}}
@media print{body{background:#fff;font-size:11pt}main{max-width:none;padding:0}section{break-inside:auto}section>h2,.part{break-after:avoid;page-break-after:avoid}section.visual{break-inside:avoid;page-break-inside:avoid}figure{margin:8px 0;padding:8px}figure img{max-height:115mm;max-width:100%;width:auto;height:auto;object-fit:contain}figcaption{break-before:avoid}.warn{break-inside:avoid}h1{font-size:17pt}}
`;
const CSS_HASH = crypto.createHash("sha256").update(CSS).digest("base64");
const CSP = `default-src 'none'; img-src data:; style-src 'sha256-${CSS_HASH}'; base-uri 'none'; form-action 'none'`;

const BAR_RE = /^(?:={88}|~{88}|-{88})$/;
const SECTION_RE = /^-{4} (?:\[subagent L(\d+)\] )?(.*?)(?: {2}\[([^\]]*)\])? -{4}$/;
const IMAGE_RE = /^\[\[image (\d+)\]\] (.*)$/;

// Leading and trailing line breaks removed in linear time (a regex alternation here can take
// quadratic time on long runs of line breaks).
function trimNewlines(s) {
  let a = 0, e = s.length;
  while (a < e && s.charCodeAt(a) === 10) a++;
  while (e > a && s.charCodeAt(e - 1) === 10) e--;
  return s.slice(a, e);
}

function sectionClass(label) {
  if (/^USER PROMPT|^QUEUED|^USER MESSAGE|^USER SHELL|^SUBAGENT PROMPT/.test(label)) return "user";
  if (/^ASSISTANT$/.test(label) || / report \d+ of \d+/.test(label)) return "assistant";
  if (/^(TOOL|FILE CHANGE|ASSISTANT BLOCK|COMMAND OUTPUT)/.test(label)) return "tool";
  if (/(^|\s)IMAGE$/.test(label)) return "visual";
  return "system";
}

// Writes the HTML document for an export text (already redacted, with tagged marker lines)
// to fd, embedding images. Returns statistics.
function writeHtml(fd, { text, tag, title, collector, deadline, docLimit = LIMITS.documentBytes, warning, summary }) {
  let bytes = 0;
  const w = (s) => { const b = Buffer.from(s, "utf8"); fs.writeSync(fd, b); bytes += b.length; };
  const stats = { embedded: 0, unique: 0, duplicates: 0, unavailable: 0, skipped: 0, imageBytes: 0, reasons: [] , pixels: 0 };
  const byHash = new Map();
  w(`<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta http-equiv="Content-Security-Policy" content="${CSP}">\n<meta name="referrer" content="no-referrer">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>${esc(title)}</title>\n<style>${CSS}</style>\n</head>\n<body>\n<main>\n`);
  const lines = text.split("\n");
  const isMarker = (l) => !!tag && typeof l === "string" && l.endsWith(tag);
  // The nearest non-blank line in a direction: separator bars next to a marker are decoration.
  const near = (k, d) => { for (let j = k + d; j >= 0 && j < lines.length; j += d) if (lines[j].trim()) return lines[j]; return null; };
  let i = 0;
  // Header: lines up to the first marker.
  const head = [];
  while (i < lines.length && !isMarker(lines[i]) && !(BAR_RE.test(lines[i]) && isMarker(near(i, 1)))) head.push(lines[i++]);
  const meta = [];
  for (let k = 1; k < head.length; k++) { if (/^Markers: /.test(head[k])) { k++; continue; } meta.push(head[k]); }
  w(`<h1>${esc(head[0] || "Claude Code handoff")}</h1>\n<div class="warn"><b>Images are not redacted.</b> ${esc(warning)}</div>\n<pre class="meta">${esc(meta.join("\n").trim())}</pre>\n`);
  let open = null; // current section class
  let buf = [];
  const depthStack = [];
  const flush = () => {
    if (!buf.length) return;
    const body = trimNewlines(buf.join("\n"));
    buf = [];
    if (!body) return;
    if (open === "tool" || open === null) { w(`<pre>${esc(body)}</pre>\n`); return; }
    // Prose with fenced code blocks, parsed line by line (linear time on any input). An
    // unclosed fence leaves the rest as code.
    let prose = [], code = null;
    const out = () => { const s = trimNewlines(prose.join("\n")); if (s.trim()) w(`<div class="prose">${esc(s)}</div>\n`); prose = []; };
    for (const l of body.split("\n")) {
      if (code === null && /^```/.test(l)) { out(); code = []; continue; }
      if (code !== null && /^```[ \t]*$/.test(l)) { w(`<pre class="code">${esc(code.join("\n"))}</pre>\n`); code = null; continue; }
      (code === null ? prose : code).push(l);
    }
    if (code !== null) w(`<pre class="code">${esc(code.join("\n"))}</pre>\n`);
    out();
  };
  const closeSection = () => { flush(); if (open !== null) w("</section>\n"); open = null; };
  // Text past the hard deadline is not written (the hook would be stopped first); the file
  // says where it ends. Checked every 4,096 lines.
  const hardDeadline = deadline ? deadline + 8000 : 0;
  for (; i < lines.length; i++) {
    if (hardDeadline && !(i & 4095) && Date.now() > hardDeadline) {
      closeSection();
      stats.truncated = true;
      w(`<p class="imgnote">The export stops here: the time limit was reached before the rest of the text (${lines.length - i} more lines) could be written.</p>\n`);
      break;
    }
    const line = lines[i];
    if (BAR_RE.test(line) && (isMarker(near(i, 1)) || isMarker(near(i, -1)))) continue;
    if (!isMarker(line)) { buf.push(line); continue; }
    const t = line.slice(0, -tag.length);
    const img = IMAGE_RE.exec(t);
    if (img) {
      flush();
      writeFigure(Number(img[1]), img[2]);
      continue;
    }
    const sec = SECTION_RE.exec(t);
    if (sec) {
      closeSection();
      const label = sec[2], ts = sec[3];
      open = sectionClass(label);
      w(`<section class="${open}"><h2>${esc(label)}${ts ? `<time>${esc(ts)}</time>` : ""}</h2>\n`);
      continue;
    }
    closeSection();
    if (/^SUBAGENT TRANSCRIPT /.test(t)) { depthStack.push(1); w(`<div class="agent"><div class="part">${esc(t)}</div>\n`); continue; }
    if (/^END SUBAGENT TRANSCRIPT /.test(t)) { if (depthStack.length) { depthStack.pop(); w(`</div>\n`); } else w(`<div class="part">${esc(t)}</div>\n`); continue; }
    if (/^ {2}• /.test(t)) { w(`<p class="event">${esc(t.trim())}</p>\n`); continue; }
    if (/^S\d+ {2}SUBAGENT /.test(t)) { open = "system"; w(`<section class="system"><h2>${esc(t)}</h2>\n`); continue; }
    if (/^FILE: /.test(t)) { open = "tool"; w(`<section class="tool"><h2>${esc(t)}</h2>\n`); continue; }
    w(`<div class="part">${esc(t)}</div>\n`);
  }
  closeSection();
  while (depthStack.pop()) w("</div>\n");
  if (summary) w(`<p class="summary"><b>Images:</b> ${esc(summary(stats))}.</p>\n`);
  w(`<footer>Exported by claude-handoff. Static document: no scripts, no external resources.</footer>\n</main>\n</body>\n</html>\n`);
  return { bytes, stats };

  function writeFigure(n, caption) {
    const rec = collector.records[n - 1];
    const note = (why) => { stats.unavailable++; stats.reasons.push(why); w(`<p class="imgnote">Image ${n} unavailable: ${esc(why)}. <span>${esc(caption)}</span></p>\n`); };
    if (!rec) return note("no record");
    if (deadline && Date.now() > deadline) { stats.skipped++; return note("not embedded: the export time limit was reached"); }
    const src = collector.source(rec);
    if (src.why) return note(src.why);
    const v = validateImage(src.buf);
    if (!v.ok) return note(`not a valid image (${v.why})`);
    const h = crypto.createHash("sha256").update(v.data).digest("hex");
    if (byHash.has(h)) {
      stats.duplicates++;
      w(`<p class="imgref">Image ${n} (${esc(caption)}) is identical to <a href="#img-${byHash.get(h)}">image ${byHash.get(h)}</a>.</p>\n`);
      return;
    }
    if (stats.unique >= LIMITS.images) { stats.skipped++; return note(`not embedded: more than ${LIMITS.images} images`); }
    if (stats.pixels + v.width * v.height > LIMITS.totalPixels) { stats.skipped++; return note(`not embedded: the ${LIMITS.totalPixels / 1e6} megapixel total image limit was reached`); }
    if (stats.imageBytes + v.data.length > LIMITS.totalImageBytes) { stats.skipped++; return note(`not embedded: the ${LIMITS.totalImageBytes / 1048576} MB total image limit was reached`); }
    const b64len = Math.ceil(v.data.length / 3) * 4;
    if (bytes + b64len + 4096 > docLimit) { stats.skipped++; return note(`not embedded: the ${Math.round(docLimit / 1048576)} MB document limit was reached`); }
    byHash.set(h, n);
    stats.unique++; stats.embedded++; stats.imageBytes += v.data.length; stats.pixels += v.width * v.height;
    const facts = [`${v.mime.slice(6).toUpperCase()} ${v.width}x${v.height}`, formatKB(v.data.length), `sha256 ${h.slice(0, 12)}`, src.provenance];
    if (v.removedMeta || v.trailing) facts.push("metadata removed");
    w(`<figure id="img-${n}"><img src="data:${v.mime};base64,`);
    // base64 in slices: never one huge string.
    for (let o = 0; o < v.data.length; o += 3 * 262144) w(v.data.subarray(o, Math.min(v.data.length, o + 3 * 262144)).toString("base64"));
    w(`" width="${v.width}" height="${v.height}" alt="${esc(`Image ${n}: ${caption}`)}"><figcaption><b>Image ${n}.</b> ${esc(caption)}<br>${esc(facts.join(" · "))}</figcaption></figure>\n`);
  }
}

function formatKB(n) {
  return n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;
}

// ---------------------------------------------------------------------------------------
// PDF through an installed Chromium-based browser
// ---------------------------------------------------------------------------------------

// Google Chrome and Chromium. Microsoft Edge only when HANDOFF_PDF_ALLOW_EDGE=1: on Windows its
// built-in Microsoft account sign-in connects to Microsoft through the operating system's
// networking, which the flags below cannot block (seen while printing; review FR-1). Brave is
// not used: headless printing did not finish in testing.
const EDGE_NOTE = "Microsoft Edge is used only with HANDOFF_PDF_ALLOW_EDGE=1, because its built-in Microsoft account sign-in can connect to Microsoft while it prints";
const POSIX_BROWSER_DIRS = ["/usr/bin", "/bin", "/usr/local/bin", "/opt/google/chrome", "/opt/microsoft/msedge", "/run/current-system/sw/bin"];
const POSIX_BROWSERS = ["google-chrome-stable", "google-chrome", "chromium", "chromium-browser"];
const POSIX_EDGE = ["microsoft-edge-stable", "microsoft-edge"];
const MAC_BROWSERS = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
];
const MAC_EDGE = ["/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"];
const WIN_BROWSERS = [
  ["Google", "Chrome", "Application", "chrome.exe"],
  ["Chromium", "Application", "chrome.exe"],
];
const WIN_EDGE = [["Microsoft", "Edge", "Application", "msedge.exe"]];

// The browser to print with, or { why }. Only fixed install locations are considered (never
// PATH, the project folder or a per-user install folder), and the program must be a regular
// file that is not writable by other accounts.
function findBrowser(env = process.env, platform = process.platform) {
  const allowEdge = env.HANDOFF_PDF_ALLOW_EDGE === "1";
  if (platform === "win32") {
    // Only "Program Files" and "Program Files (x86)" on the system drive: an environment value
    // pointing anywhere else (such as a project folder) is ignored. Unlike on macOS and Linux,
    // folder permissions are not checked here: these folders are writable only by
    // administrators on a standard Windows installation.
    const sysDrive = /^[A-Za-z]:$/.test(env.SystemDrive || "") ? env.SystemDrive : "C:";
    const roots = [env.ProgramFiles, env["ProgramFiles(x86)"], env.ProgramW6432].filter((r) => typeof r === "string" && /^[A-Za-z]:\\Program Files(?: \(x86\))?\\?$/i.test(r) && r.slice(0, 2).toLowerCase() === sysDrive.toLowerCase()).map((r) => r.replace(/\\$/, ""));
    const winFind = (list) => {
      for (const parts of list) for (const r of [...new Set(roots)]) {
        const file = path.win32.join(r, ...parts);
        try {
          const st = fs.lstatSync(file);
          if (!st.isFile() || st.isSymbolicLink()) continue;
          if (keyOf(fs.realpathSync.native(file)) !== keyOf(file)) continue; // no junctions or links
          return { file, name: parts[parts.length - 1] };
        } catch {}
      }
      return null;
    };
    const found = winFind(WIN_BROWSERS) || (allowEdge ? winFind(WIN_EDGE) : null);
    if (found) return found;
    return { why: winFind(WIN_EDGE) ? `no Google Chrome or Chromium was found in Program Files, and ${EDGE_NOTE}` : "no Google Chrome or Chromium was found in Program Files" };
  }
  const uid = typeof process.getuid === "function" ? process.getuid() : -1;
  const trusted = (file, mustBeIn) => {
    try {
      const real = fs.realpathSync(file);
      if (mustBeIn && !real.startsWith(mustBeIn)) return null;
      if (/^\/(?:usr\/bin\/snap|snap\/)/.test(real)) return null; // snap: confinement cannot read the temporary files
      const st = fs.statSync(real);
      if (!st.isFile() || (st.mode & 0o022) || !(st.mode & 0o111)) return null;
      if (st.uid !== 0 && !(platform === "darwin" && st.uid === uid)) return null;
      // Linux: every folder above it must also be root-owned and not writable by others
      // (sticky folders aside), so the program cannot be swapped after this check.
      if (platform !== "darwin") {
        for (let d = path.dirname(real); ; d = path.dirname(d)) {
          const ds = fs.statSync(d);
          if (ds.uid !== 0 || ((ds.mode & 0o022) && !(ds.mode & 0o1000))) return null;
          if (d === path.dirname(d)) break;
        }
      }
      return real;
    } catch { return null; }
  };
  if (platform === "darwin") {
    const macFind = (list) => { for (const f of list) { const r = trusted(f, f.slice(0, f.indexOf(".app/") + 5)); if (r) return { file: r, name: path.basename(f) }; } return null; };
    const found = macFind(MAC_BROWSERS) || (allowEdge ? macFind(MAC_EDGE) : null);
    if (found) return found;
    return { why: macFind(MAC_EDGE) ? `no Google Chrome or Chromium was found in /Applications, and ${EDGE_NOTE}` : "no Google Chrome or Chromium was found in /Applications" };
  }
  const posixFind = (list) => { for (const name of list) for (const d of POSIX_BROWSER_DIRS) { const r = trusted(path.join(d, name)); if (r) return { file: r, name }; } return null; };
  const found = posixFind(POSIX_BROWSERS) || (allowEdge ? posixFind(POSIX_EDGE) : null);
  if (found) return found;
  return { why: `no trusted Google Chrome or Chromium was found in ${POSIX_BROWSER_DIRS.join(", ")} (snap and Flatpak browsers are not used)${posixFind(POSIX_EDGE) ? "; " + EDGE_NOTE : ""}` };
}

// Arguments: headless, a new empty profile, no extensions, no first-run or background
// services, no system keychain. Network: every request made through the browser's network
// stack must go through a proxy (loopback included), and every host name and address, the
// proxy's own included, is mapped to "not found", so each such request fails before a
// connection is made. Parts of a browser that use the operating system's networking are not
// covered (hence no Edge by default, see above). The browser's sandbox is left on.
function browserArgs(profile, out, url) {
  return [
    "--headless", "--no-first-run", "--no-default-browser-check", `--user-data-dir=${profile}`,
    "--disable-extensions", "--disable-background-networking", "--disable-component-update", "--disable-sync",
    "--disable-default-apps", "--no-pings", "--disable-domain-reliability", "--disable-breakpad",
    "--password-store=basic", "--use-mock-keychain",
    "--proxy-server=http://127.0.0.1:9", "--proxy-bypass-list=<-loopback>", "--host-resolver-rules=MAP * ~NOTFOUND",
    "--no-pdf-header-footer", "--print-to-pdf-no-header", `--print-to-pdf=${out}`, url,
  ];
}

// The browser gets only the environment it needs to run and find fonts and the display, not
// the rest of the user's environment (which may hold tokens). Names are case-insensitive on
// Windows; the temporary-folder variables point into the work folder.
const BROWSER_ENV = /^(?:SYSTEMROOT|WINDIR|SYSTEMDRIVE|PROGRAMFILES|PROGRAMFILES\(X86\)|PROGRAMW6432|PROGRAMDATA|ALLUSERSPROFILE|COMMONPROGRAMFILES(?:\(X86\))?|COMMONPROGRAMW6432|LOCALAPPDATA|APPDATA|USERPROFILE|HOMEDRIVE|HOMEPATH|PUBLIC|PATH|PATHEXT|COMSPEC|OS|NUMBER_OF_PROCESSORS|PROCESSOR_[A-Z]+|USERNAME|USERDOMAIN|HOME|USER|LOGNAME|SHELL|DISPLAY|WAYLAND_DISPLAY|XAUTHORITY|XDG_RUNTIME_DIR|XDG_DATA_DIRS|XDG_CONFIG_DIRS|LANG|LANGUAGE|LC_[A-Z]+|TZ|FONTCONFIG_[A-Z_]+)$/;
function browserEnv(env, tmpDir) {
  const out = {};
  for (const [k, v] of Object.entries(env)) if (BROWSER_ENV.test(k.toUpperCase()) && typeof v === "string") out[k] = v;
  return { ...out, TMP: tmpDir, TEMP: tmpDir, TMPDIR: tmpDir };
}

// Prints htmlFile to a PDF. Returns { ok: true, pdf: Buffer, browser } or { ok: false, why }.
function printPdf(htmlFile, { timeoutMs, browser = findBrowser() } = {}) {
  if (!browser.file) return { ok: false, why: browser.why };
  if (!(timeoutMs > 5000)) return { ok: false, why: "not enough time was left before the hook time limit" };
  let work;
  try {
    work = fs.mkdtempSync(path.join(os.tmpdir(), "handoff-pdf-"));
    const profile = path.join(work, "profile");
    fs.mkdirSync(profile, { mode: 0o700 });
    const src = path.join(work, "export.html");
    fs.copyFileSync(htmlFile, src, fs.constants.COPYFILE_EXCL);
    const out = path.join(work, "export.pdf");
    const tmpDir = path.join(work, "tmp");
    fs.mkdirSync(tmpDir, { mode: 0o700 });
    const url = require("url").pathToFileURL(src).href;
    const r = spawnSync(browser.file, browserArgs(profile, out, url), {
      stdio: "ignore", shell: false, windowsHide: true, cwd: work, timeout: timeoutMs, killSignal: "SIGKILL",
      // The browser's own temporary files go inside the work folder and are removed with it.
      env: browserEnv(process.env, tmpDir),
    });
    if (r.error) return { ok: false, why: r.error.code === "ETIMEDOUT" ? `${browser.name} did not finish within ${Math.round(timeoutMs / 1000)} s` : `${browser.name} could not be run (${r.error.code || r.error.message})` };
    if (!fs.existsSync(out)) {
      // On Linux an abort at start-up is usually the browser refusing to run without its sandbox
      // (for example Ubuntu restricting user namespaces for browsers without an AppArmor profile).
      // handoff never turns the sandbox off.
      const hint = r.signal === "SIGABRT" && process.platform === "linux" ? "; it probably could not start its security sandbox here (a browser installed from your distribution's or the vendor's package usually can)" : "";
      return { ok: false, why: `${browser.name} exited with ${r.signal || "code " + r.status} without writing a PDF${hint}` };
    }
    const pdf = fs.readFileSync(out);
    if (pdf.length < 64 || pdf.toString("latin1", 0, 5) !== "%PDF-" || !/%%EOF\s*$/.test(pdf.toString("latin1", pdf.length - 32))) return { ok: false, why: `${browser.name} wrote an incomplete PDF` };
    return { ok: true, pdf, browser: browser.name };
  } catch (err) {
    return { ok: false, why: `unexpected error (${err && err.message ? err.message : String(err)})` };
  } finally {
    if (work) try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch {}
  }
}

module.exports = {
  LIMITS, validateImage, scanImages, selectClean, createCollector, buildReadIndex, writeHtml, findBrowser, printPdf,
  scratchpadDirs, changesState, browserArgs, browserEnv, CSP, esc, trimNewlines,
};
