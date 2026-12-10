// Test preload: makes fs.renameSync fail (EPERM) when the destination's file name equals
// $HANDOFF_FAIL_RENAME, to simulate a locked or read-only settings file mid-install.
"use strict";
const fs = require("fs");
const path = require("path");
const orig = fs.renameSync;
fs.renameSync = function (from, to) {
  if (process.env.HANDOFF_FAIL_RENAME && path.basename(String(to)) === process.env.HANDOFF_FAIL_RENAME) {
    const e = new Error(`EPERM: operation not permitted, rename '${from}' -> '${to}'`);
    e.code = "EPERM";
    throw e;
  }
  return orig.apply(this, arguments);
};
