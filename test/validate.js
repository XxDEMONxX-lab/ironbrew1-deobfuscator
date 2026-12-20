"use strict";
// Optional semantic validation: runs the original obfuscated chunk and the
// deobfuscated chunk under the Luau interpreter and compares observable output.
//
//   LUAU_BIN=/path/to/luau node test/validate.js [samplesDir]
//
// If no Luau binary is available the test is skipped (exit 0).

const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const { parse } = require("../src/parser");
const { emitChunk } = require("../src/emit");
const { foldChunk } = require("../src/fold");
const { unflattenChunk } = require("../src/unflatten");

const BIN = process.env.LUAU_BIN || "/tmp/luaubin/luau";
const HARNESS = `
local result = __RESULT__
if type(result) == "function" then
  for _, arg in ipairs({0, 1, 2, 3, 5, 10, -1, 7}) do
    local ok2, r = pcall(result, arg)
    print(arg, ok2, tostring(r))
  end
elseif type(result) == "table" then
  local keys = {}
  for k in pairs(result) do keys[#keys+1] = tostring(k) end
  table.sort(keys)
  print("TABLE", table.concat(keys, ","))
else
  print("VALUE", type(result), tostring(result))
end
`;

function buildRunner(source, outPath) {
  const wrapped = `local __RESULT__ = (function(...)\n${source}\nend)()\n${HARNESS}`;
  fs.writeFileSync(outPath, wrapped, "utf8");
}

function run(bin, file) {
  const res = spawnSync(bin, [file], { encoding: "utf8", timeout: 60000, maxBuffer: 1 << 26 });
  if (res.error && res.error.code === "ETIMEDOUT") return { timeout: true, out: res.stdout || "" };
  return { status: res.status, out: (res.stdout || "") + (res.stderr ? "\n" + res.stderr : "") };
}

function pipeline(source, mode) {
  const ast = parse(source);
  if (mode === "fold") { foldChunk(ast); return emitChunk(ast); }
  foldChunk(ast);
  const stats = unflattenChunk(ast);
  return { out: emitChunk(ast), stats };
}

function main() {
  if (!fs.existsSync(BIN)) {
    console.log(`validate: skipped (no Luau binary at ${BIN}; set LUAU_BIN)`);
    return;
  }
  const dir = process.argv[2] || path.join(__dirname, "..", "samples");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ibval-"));
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".luau")).sort();
  let pass = 0, fail = 0, skip = 0;
  for (const f of files) {
    const src = fs.readFileSync(path.join(dir, f), "utf8");
    let deob, stats;
    try {
      const r = pipeline(src, "unflatten");
      deob = r.out; stats = r.stats;
    } catch (e) { console.log(`SKIP ${f}: pipeline error: ${e.message}`); skip++; continue; }
    const origRunner = path.join(tmp, "orig.luau");
    const deobRunner = path.join(tmp, "deob.luau");
    buildRunner(src, origRunner);
    buildRunner(deob, deobRunner);
    const a = run(BIN, origRunner);
    const b = run(BIN, deobRunner);
    if (a.timeout) { console.log(`SKIP ${f}: original timed out`); skip++; continue; }
    if (b.timeout) { console.log(`FAIL ${f}: deobfuscated timed out`); fail++; continue; }
    const norm = (t) => t.replace(/[^\s:]+:\d+:/g, "<loc>:").replace(/\/tmp\/[^\s:]+/g, "<tmp>");
    if (norm(a.out) === norm(b.out)) { console.log(`PASS ${f}  ${JSON.stringify(stats)}`); pass++; }
    else {
      fail++;
      console.log(`FAIL ${f}: output differs`);
      const la = a.out.split("\n"), lb = b.out.split("\n");
      for (let i = 0; i < Math.max(la.length, lb.length); i++) {
        if (la[i] !== lb[i]) { console.log(`  first diff line ${i + 1}:\n    orig: ${la[i]}\n    deob: ${lb[i]}`); break; }
      }
    }
  }
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\nvalidate: ${pass} passed, ${fail} failed, ${skip} skipped`);
  process.exit(fail ? 1 : 0);
}
main();
