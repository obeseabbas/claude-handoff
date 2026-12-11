// Synthetic test images (generated, no real content). PNGs are built here; the JPEG is a
// 96x64 gradient made with a standard encoder; the WebP and GIF are the well-known 1x1 test
// images used for browser feature detection.
"use strict";
const zlib = require("zlib");

const CRC = [];
for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; CRC[n] = c >>> 0; }
const crc = (b) => { let c = 0xffffffff; for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function chunk(type, data, badCrc) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const c = Buffer.alloc(4); c.writeUInt32BE(badCrc ? (crc(td) ^ 1) >>> 0 : crc(td));
  return Buffer.concat([len, td, c]);
}
// PNG, RGB 8-bit. opts: { text: "..." (tEXt chunk), trailing: Buffer, badCrc, claimW, claimH, noise: true }
function png(w, h, opts = {}) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(opts.claimW || w, 0); ihdr.writeUInt32BE(opts.claimH || h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  const seed = opts.seed || 1;
  let s = seed;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = y * (w * 3 + 1) + 1 + x * 3;
    if (opts.noise) { for (let c = 0; c < 3; c++) { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; raw[o + c] = s & 255; } }
    else { raw[o] = (x * 255 / w + seed * 40) & 255; raw[o + 1] = (y * 255 / h) & 255; raw[o + 2] = ((x + y + seed * 17) * 3) & 255; }
  }
  const parts = [Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", ihdr)];
  if (opts.text) parts.push(chunk("tEXt", Buffer.from(opts.text, "latin1")));
  parts.push(chunk("IDAT", zlib.deflateSync(raw, { level: opts.noise ? 1 : 6 }), opts.badCrc), chunk("IEND", Buffer.alloc(0)));
  if (opts.trailing) parts.push(opts.trailing);
  return Buffer.concat(parts);
}
const JPEG = Buffer.from("/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCABAAGADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD894NK/wBmtGDSvauig0rpxWhBpXtX9ZVMZ5nyuDx+2pz0Gle1aEGldOK6KDSv9mtCDSuny15lTGeZ9vg8ftqc9BpXTitCDSuny10UGlf7NaMGldOK82pjPM+4weP21Odg0r/ZrRg0r/ZroYNK6cVowaV7V5lTGeZ9vg8ftqc7BpXTitGDSunFdDBpXTitGDSv9mvMqYzzPuMHj9tTnYNJ6fLWjBpX+zXQwaV0+WtGDSuny15lTGeZ9vg8ftqfPcGldOK0INJ6fLXRQaV/s1oQaV0+WvpqmM8z/KLB4/bU56DSv9mtCDSeny10UGldOK0INK6cV5lTGeZ9xg8ftqc9BpXtWjBpXtXQwaV7VowaV0+WvMqYzzPt8Hj9tTnYNK6cVowaV/s10MGldPlrRg0r/ZrzKmM8z7jB4/bU52DSeny1owaV/s10MGldOK0YNK9q82pjPM+3weP21Odg0rpxWjBpXtXRQaV04rQg0rpxXmVMZ5n3GDx+2p89waV0+WtCDSvauig0rpxWhBpXTivpamM8z/KLB4/bU56DSvatGDSunFdDBpX+zWjBpXT5a8ypjPM+3weP21Odg0r/AGa0YNK/2a6GDSv9mtGDSv8AZrzKmM8z7jB4/bU52DSeny1owaV04roYNK9q0YNK/wBmvNqYzzPt8Hj9tTnYNK6cVowaV/s10UGldOK0INJ6fLXmVMZ5n3GDx+2pz0Glf7NaEGldPlrooNK6fLWhBpXtXmVMZ5n2+Dx+2p89waV/s1owaV/s10MGldOK0YNK6fLX0tTGeZ/lFg8ftqc7BpX+zWjBpXT5f0roYNK9q0YNK6fLXm1MZ5n3GDx+2pzsGle1aMGldOK6GDSvatGDSv8AZrzKmM8z7fB4/bU56DSv9mtCDSv9muig0np8taEGldPlrzKmM8z7jB4/bU56DSuny1oQaV/s10UGldPlrQg0r2rzamM8z7fB4/bU56DSunFaEGldOK6KDSv9mtGDSunFeZUxnmfcYPH7an//2Q==", "base64");
// The JPEG with an EXIF block (orientation and a fake GPS text) and a comment segment added.
function jpegWithMeta(orientation = 6) {
  const tiff = Buffer.from([0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 2, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0, 0x88, 0x25, 0, 4, 0, 0, 0, 1, 0, 0, 0, 0x26, 0, 0, 0, 0]);
  const exif = Buffer.concat([Buffer.from("Exif\0\0", "latin1"), tiff, Buffer.from("GPS-LOCATION-51.5N-0.12W\0", "latin1")]);
  const app1 = Buffer.concat([Buffer.from([0xff, 0xe1]), Buffer.from([(exif.length + 2) >> 8, (exif.length + 2) & 255]), exif]);
  const com = Buffer.from("SECRET-COMMENT-IN-JPEG", "latin1");
  const comSeg = Buffer.concat([Buffer.from([0xff, 0xfe, 0, com.length + 2]), com]);
  return Buffer.concat([JPEG.subarray(0, 2), app1, comSeg, JPEG.subarray(2)]);
}
const WEBP_LOSSLESS = Buffer.from("UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==", "base64");
const WEBP_LOSSY = Buffer.from("UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA", "base64");
const GIF = Buffer.from("R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==", "base64");
const SVG_AS_PNG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script></svg>');

module.exports = { chunk, png, JPEG, jpegWithMeta, WEBP_LOSSLESS, WEBP_LOSSY, GIF, SVG_AS_PNG };
