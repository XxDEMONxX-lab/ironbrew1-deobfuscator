"use strict";

// Smoke test for the optional dynamic backend. Skips when it is not installed
// so `npm test` stays dependency-free.

const fs = require("fs");
const os = require("os");
const path = require("path");
const { deobfuscateFull, installed } = require("../src/full");
const { parse } = require("../src/parser");

if (!installed()) {
  console.log("full: skipped (run scripts/setup-full.js to enable)");
  process.exit(0);
}

const cases = [
  ["blocks_1", [/for i = 1, 4 do/, /until n >= 13/, /return function/]],
  ["blocks_2", [/return function/]],
  ["setup_1", [/return|print/]],
  ["proxy_1", [/return/]],
  ["closures_1", [/function/]],
  ["errors_1", [/error/]],
];

let pass = 0;
let fail = 0;
for (const [name, needles] of cases) {
  const input = path.join(__dirname, "..", "samples", name + ".luau");
  const out = path.join(os.tmpdir(), `ib1-full-${name}-${process.pid}.luau`);
  try {
    const r = deobfuscateFull(input, out, { quiet: true });
    parse(r.source);
    for (const re of needles) if (!re.test(r.source)) throw new Error(`missing ${re}`);
    console.log(`ok   ${name}: ${r.source.split("\n").length} lines`);
    pass++;
  } catch (e) {
    console.log(`FAIL ${name}: ${e.message}`);
    fail++;
  } finally {
    try {
      fs.unlinkSync(out);
    } catch {}
  }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
