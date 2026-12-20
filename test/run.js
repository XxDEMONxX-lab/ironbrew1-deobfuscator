"use strict";

const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const { parse } = require("../src/parser");
const { emitChunk } = require("../src/emit");
const { foldChunk } = require("../src/fold");
const { unflattenChunk } = require("../src/unflatten");
const { deobfuscate } = require("../src");

let passed = 0, failed = 0;
function ok(cond, name, detail) {
  if (cond) { passed++; console.log(`  ok   ${name}`); }
  else { failed++; console.log(`  FAIL ${name}${detail ? " :: " + detail : ""}`); }
}
function eq(a, b, name) { ok(a === b, name, a === b ? "" : `\n    expected: ${JSON.stringify(b)}\n    actual:   ${JSON.stringify(a)}`); }

function roundtrip(src, name) {
  const e1 = emitChunk(parse(src));
  const e2 = emitChunk(parse(e1));
  eq(e2, e1, `${name}: emit is stable and re-parseable`);
  return e1;
}

console.log("lexer / parser / emitter");
roundtrip(`local a, b = 1, 2\nreturn a + b\n`, "basic");
roundtrip(`local t = { 1, 2, [3] = 4, x = 5 }\nreturn t.x\n`, "tables");
roundtrip(`local function f(...)\n  local x = ...\n  return x\nend\nreturn f(1)\n`, "varargs");
roundtrip(`local x = 0\nfor i = 1, 10, 2 do x += i end\nreturn x\n`, "numeric for + compound assign");
roundtrip(`local x = 0\nwhile x < 10 do x += 1 if x == 5 then continue end end\nreturn x\n`, "continue");
roundtrip(`local s = [[hello\nworld]]\nreturn s .. "!"\n`, "long string");
roundtrip(`local t = {}\nfunction t:m(a) return self, a end\nreturn t:m(1)\n`, "method + function stmt");
roundtrip(`local a = 7 // 2\nreturn a .. ":" .. tostring(a % 2)\n`, "integer division + concat");
roundtrip(`local a = 1\nreturn if a > 0 then "pos" elseif a < 0 then "neg" else "zero"\n`, "if-expression");
roundtrip(`return f(")")\n`, "string literal does not match punctuation");

console.log("constant folding");
{
  const ast = parse(`local bi = {10, 20, 30}\nreturn bi[1] + bi[2] * 2\n`);
  foldChunk(ast);
  const out = emitChunk(ast);
  ok(/return 50/.test(out), "folds read-only table reads and arithmetic", out);
}
{
  // A mutable local must NOT be constant-propagated (it changes in a loop).
  const ast = parse(`local x = 0\nfor i = 1, 3 do x = x + i end\nreturn x\n`);
  foldChunk(ast);
  const out = emitChunk(ast);
  ok(/x = x \+ i/.test(out), "does not propagate mutable locals", out);
}
{
  const ast = parse(`local bi = { 5 }\nlocal t = bi\nreturn t[1]\n`);
  foldChunk(ast);
  const out = emitChunk(ast);
  ok(/t\[1\]/.test(out), "does not fold aliased tables", out);
}

console.log("control-flow unflattening");
{
  const src = fs.readFileSync(path.join(__dirname, "fixtures", "acyclic.luau"), "utf8");
  const { code, stats } = deobfuscate(src);
  ok(stats.unflattened >= 1, "acyclic machine is unflattened");
  ok(!/while true do/.test(code), "acyclic machine no longer uses a dispatch loop", code);
  ok(/x = x \+ 100/.test(code), "effect statements are preserved");
  ok(/if x == 1 then/.test(code), "conditional is reconstructed");
  emitChunk(parse(code)); // must re-parse
}
{
  const src = fs.readFileSync(path.join(__dirname, "fixtures", "cyclic.luau"), "utf8");
  const { code, stats } = deobfuscate(src);
  ok(stats.fallback >= 1, "cyclic machine falls back");
  ok(/while true do/.test(code), "cyclic fallback keeps a loop");
  emitChunk(parse(code));
}

console.log("samples");
const sampleDir = path.join(__dirname, "..", "samples");
if (fs.existsSync(sampleDir)) {
  const files = fs.readdirSync(sampleDir).filter((f) => f.endsWith(".luau"));
  for (const f of files) {
    const src = fs.readFileSync(path.join(sampleDir, f), "utf8");
    try {
      const { code } = deobfuscate(src);
      emitChunk(parse(code));
      ok(true, `${f}: parsed, deobfuscated and re-parsed`);
    } catch (e) {
      ok(false, `${f}: ${e.message}`);
    }
  }
} else {
  console.log("  (no samples directory; skipping)");
}

// Optional semantic validation against Luau (set LUAU_BIN to enable).
const LUAU = process.env.LUAU_BIN;
if (LUAU && fs.existsSync(LUAU)) {
  console.log("semantic validation (Luau)");
  try {
    const out = execFileSync(process.execPath, [path.join(__dirname, "validate.js")], { encoding: "utf8" });
    process.stdout.write(out.split("\n").map((l) => "  " + l).join("\n"));
    if (!/0 failed/.test(out)) failed++;
  } catch (e) {
    process.stdout.write(e.stdout || "");
    failed++;
  }
} else {
  console.log("semantic validation skipped (set LUAU_BIN to a Luau interpreter to enable)");
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
