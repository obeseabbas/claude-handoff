// Test preload: right after the installer writes its new settings to a temp file, another
// "program" changes settings.json ($HANDOFF_TOUCH_SETTINGS), to simulate a concurrent edit.
// The installer must notice before replacing the file.
"use strict";
const fs = require("fs");
const path = require("path");
const target = process.env.HANDOFF_TOUCH_SETTINGS;
const orig = fs.writeFileSync;
let done = false;
fs.writeFileSync = function (file) {
  const r = orig.apply(this, arguments);
  if (!done && target && typeof file === "string" && path.basename(file).startsWith(path.basename(target) + ".handoff-tmp-")) {
    done = true;
    orig.call(fs, target, '{"theme":"light"}');
  }
  return r;
};
