#!/usr/bin/env node
"use strict";

// Installs the optional dynamic backend used by `--full`.
//
// The backend is not committed to this repository: it is fetched from its
// upstream projects into vendor/ib1 (git-ignored). `custom-luau.exe` and the
// recorder/lifter JS are MIT; `semantic-lifter.exe` is PolyForm Strict 1.0.0
// (noncommercial), so it is only downloaded after an explicit opt-in.

const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
const VENDOR = path.join(ROOT, "vendor", "ib1");
const SRC = path.join(VENDOR, "devert", "src");
const BIN = path.join(VENDOR, "bin");
const REF = "https://github.com/ezmkmey/ironbrew1-deobfuscator.git";

const args = process.argv.slice(2);
const accept = args.includes("--accept-semantic-lifter-license");
const force = args.includes("--force");

function findWine() {
  const candidates = [
    "/usr/lib/wine/wine64",
    "/usr/bin/wine64",
    "/usr/bin/wine",
    "/usr/local/bin/wine64",
  ];
  for (const c of candidates) if (fs.existsSync(c)) return c;
  const r = spawnSync("sh", ["-c", "command -v wine64 || command -v wine"], { encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim().split("\n")[0] : null;
}

function patchDriver(file) {
  let s = fs.readFileSync(file, "utf8");
  if (s.includes("cluWin")) return false;

  const anchor = 'const clu = process.env.CUSTOM_LUAU || path.join(__dirname, "custom-luau.exe");';
  if (!s.includes(anchor)) throw new Error("unexpected devirt.js: cannot find CUSTOM_LUAU line");
  s = s.replace(
    anchor,
    anchor +
      '\nconst cluWin = process.env.CUSTOM_LUAU_WIN || clu;' +
      '\nconst toWin = (p) => process.env.USE_WIN_PATHS ? "Z:" + path.resolve(p).replace(/\\//g, "\\\\") : p;'
  );

  const emit = 'run("emit", bexe, ["emit-luau", at("ir.json"), at("emitted.luau"), "standard-luau", clu], "emit.log");';
  if (!s.includes(emit)) throw new Error("unexpected devirt.js: cannot find emit step");
  s = s.replace(
    emit,
    'run("emit", bexe, ["emit-luau", toWin(at("ir.json")), toWin(at("emitted.luau")), "standard-luau", cluWin], "emit.log");'
  );

  const names = 'const res = spawnSync(clu, ["--devert", "names", "--", at("emitted.luau"), at("named.luau")]';
  if (!s.includes(names)) throw new Error("unexpected devirt.js: cannot find names step");
  s = s.replace(
    names,
    'const res = spawnSync(clu, ["--devert", "names", "--", toWin(at("emitted.luau")), toWin(at("named.luau"))]'
  );

  const same = 'const same = run("same", clu, ["--same", at("emitted.luau"), at("named.luau")]';
  if (!s.includes(same)) throw new Error("unexpected devirt.js: cannot find --same step");
  s = s.replace(
    same,
    'const same = run("same", clu, ["--same", toWin(at("emitted.luau")), toWin(at("named.luau"))]'
  );

  fs.writeFileSync(file, s);
  return true;
}

function main() {
  const wine = findWine();
  if (!wine) {
    console.error("setup-full: Wine is required to run the Windows backend.");
    console.error("  Debian/Ubuntu: sudo apt-get install -y --no-install-recommends wine64");
    process.exit(1);
  }

  if (force && fs.existsSync(SRC)) fs.rmSync(SRC, { recursive: true, force: true });

  if (!fs.existsSync(path.join(SRC, "devirt.js"))) {
    if (!accept) {
      console.error("setup-full: the full backend bundles semantic-lifter.exe,");
      console.error("which is licensed under PolyForm Strict 1.0.0 (noncommercial use only).");
      console.error("Re-run with --accept-semantic-lifter-license to fetch it into vendor/ib1.");
      process.exit(2);
    }
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ib1-ref-"));
    try {
      console.log("setup-full: fetching backend ...");
      const r = spawnSync("git", ["clone", "--depth", "1", REF, path.join(tmp, "repo")], {
        stdio: "inherit",
      });
      if (r.status !== 0) throw new Error("git clone failed");
      fs.mkdirSync(SRC, { recursive: true });
      fs.cpSync(path.join(tmp, "repo", "devert", "src"), SRC, { recursive: true });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  const patched = patchDriver(path.join(SRC, "devirt.js"));
  console.log(`setup-full: driver ${patched ? "patched for Wine paths" : "already patched"}`);

  fs.mkdirSync(BIN, { recursive: true });
  const wrapper = (name, exe) => {
    const p = path.join(BIN, name);
    fs.writeFileSync(
      p,
      "#!/bin/sh\n" +
        "export WINEDEBUG=-all\n" +
        'export WINEPREFIX="${WINEPREFIX:-$HOME/.wine-ib}"\n' +
        'export WINEDLLOVERRIDES="mscoree,mshtml="\n' +
        `exec ${wine} ${exe} "$@"\n`
    );
    fs.chmodSync(p, 0o755);
  };
  wrapper("custom-luau", path.join(SRC, "custom-luau.exe"));
  wrapper("semantic-lifter", path.join(SRC, "backend", "semantic-lifter.exe"));

  fs.writeFileSync(
    path.join(VENDOR, "NOTICE.md"),
    [
      "# Full backend (not committed)",
      "",
      "Fetched by `scripts/setup-full.js`; this directory is git-ignored.",
      "",
      "- `devert/src/custom-luau.exe`, `devert/src/recorder/`, `devert/src/lift/`, `devert/src/devirt.js`",
      "  come from https://github.com/ezmkmey/ironbrew1-deobfuscator (MIT).",
      "- `devert/src/backend/semantic-lifter.exe` comes from",
      "  https://github.com/luawl/semantic-lifter and is licensed under",
      "  PolyForm Strict 1.0.0 (noncommercial use only). See `devert/src/backend/license.md`.",
      "",
      "The backend runs as Windows binaries under Wine. It is an opaque,",
      "third-party executable: review it before running it.",
      "",
    ].join("\n")
  );

  console.log("setup-full: ok");
  console.log("  try: node bin/deobfuscate.js samples/blocks_1.luau out.luau --full");
}

try {
  main();
} catch (e) {
  console.error(`setup-full: ${e.message}`);
  process.exit(1);
}
