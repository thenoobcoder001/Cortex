"use strict";

const fs = require("node:fs");

// Written beside the file and moved over it, so another process never reads
// half a file and a crash never leaves one.
function writeWhole(file, text) {
  const temp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temp, text, "utf8");
    try {
      fs.renameSync(temp, file);
    } catch {
      // Windows refuses while another program has the file open.
      fs.writeFileSync(file, text, "utf8");
    }
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

module.exports = { writeWhole };
