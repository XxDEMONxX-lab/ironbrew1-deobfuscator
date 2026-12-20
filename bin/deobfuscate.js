#!/usr/bin/env node
"use strict";

const fs = require("fs");
const path = require("path");
const { deobfuscate } = require("../src");

function usage(code = 0) {
  const out = code ? console.error : console.log;
  out("usage: ironbrew1-deobfuscate <input.luau> [output.luau] [options]");
  out("");
  out("options:");
  out("  -o, --output <file>   output file (default: <input>.deob.luau)");
  out("      --fold-only       only constant-fold, do not unflatten control flow");
  out("      --budget <n>      max blocks emitted per unflattened machine (default 20000)");
  out("      --stats           print transformation statistics to stderr");
  out("      --stdout          write result to stdout instead of a file");
  out("  -h, --help            show this help");
  process.exit(code);
}

function main() {
  const argv = process.argv.slice(2);
  let input = null;
  let output = null;
  let foldOnly = false;
  let stdout = false;
  let showStats = false;
  let budget = 20000;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h" || a === "--help") usage(0);
    else if (a === "-o" || a === "--output") output = argv[++i];
    else if (a === "--fold-only") foldOnly = true;
    else if (a === "--stdout") stdout = true;
    else if (a === "--stats") showStats = true;
    else if (a === "--budget") budget = Number(argv[++i]);
    else if (a.startsWith("-")) { console.error(`unknown option ${a}`); usage(2); }
    else if (!input) input = a;
    else if (!output) output = a;
    else { console.error(`unexpected argument ${a}`); usage(2); }
  }

  if (!input) usage(2);
  if (!fs.existsSync(input)) { console.error(`no such file: ${input}`); process.exit(1); }

  const source = fs.readFileSync(input, "utf8");
  let result;
  try {
    result = deobfuscate(source, { foldOnly, budget });
  } catch (e) {
    console.error(`deobfuscate: ${e.message}`);
    if (process.env.DEBUG) console.error(e.stack);
    process.exit(1);
  }

  if (showStats) {
    const s = result.stats;
    console.error(`deobfuscate: unflattened=${s.unflattened} fallback=${s.fallback} flattenedDispatch=${s.flattened}`);
  }

  if (stdout) {
    process.stdout.write(result.code);
    return;
  }

  const outPath = output || (input.replace(/\.(luau|lua)$/i, "") + ".deob.luau");
  fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
  fs.writeFileSync(outPath, result.code);
  const inLines = source.split("\n").length;
  const outLines = result.code.split("\n").length;
  console.log(`deobfuscate: wrote ${outPath} (${outLines} lines, was ${inLines})`);
}

main();
