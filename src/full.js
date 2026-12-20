"use strict";

// Optional dynamic backend: recovers the original program by recording the
// IronBrew1 VM at run time and lifting the trace back to Luau.
//
// The backend is a separate, git-ignored download (see scripts/setup-full.js)
// because it ships opaque Windows binaries. It runs under Wine.

const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
const VENDOR = path.join(ROOT, "vendor", "ib1");
const SRC = path.join(VENDOR, "devert", "src");
const BIN = path.join(VENDOR, "bin");

const INSTALL_HINT =
  "full backend not installed; run: node scripts/setup-full.js --accept-semantic-lifter-license";

function toWin(p) {
  return "Z:" + path.resolve(p).replace(/\//g, "\\");
}

function installed() {
  return (
    fs.existsSync(path.join(SRC, "devirt.js")) &&
    fs.existsSync(path.join(BIN, "custom-luau")) &&
    fs.existsSync(path.join(BIN, "semantic-lifter"))
  );
}

/**
 * Recover source from an IronBrew1 chunk with the dynamic backend.
 *
 * @param {string} input   obfuscated .luau file
 * @param {string} output  destination file
 * @param {object} [options]
 * @param {string} [options.winePrefix]  WINEPREFIX for the backend
 * @param {boolean} [options.quiet=false] capture backend logs instead of inheriting stdio
 * @returns {{output:string, source:string}}
 */
function deobfuscateFull(input, output, options = {}) {
  if (!installed()) throw new Error(INSTALL_HINT);

  const inPath = path.resolve(input);
  const outPath = path.resolve(output);
  if (!fs.existsSync(inPath)) throw new Error(`no such file: ${input}`);

  const prefix =
    options.winePrefix || process.env.WINEPREFIX || path.join(os.homedir(), ".wine-ib");
  const env = {
    ...process.env,
    CUSTOM_LUAU: path.join(BIN, "custom-luau"),
    CUSTOM_LUAU_WIN: toWin(path.join(SRC, "custom-luau.exe")),
    SL_EXE: path.join(BIN, "semantic-lifter"),
    USE_WIN_PATHS: "1",
    WINEPREFIX: prefix,
    WINEDEBUG: "-all",
    WINEDLLOVERRIDES: "mscoree,mshtml=",
  };

  const r = spawnSync(process.execPath, [path.join(SRC, "devirt.js"), inPath, outPath], {
    env,
    stdio: options.quiet ? ["ignore", "pipe", "pipe"] : "inherit",
    encoding: "utf8",
  });
  if (r.error) throw r.error;
  if (r.status !== 0) {
    const tail = (r.stderr || "").trim().split("\n").slice(-3).join(" ");
    throw new Error(`full backend failed (exit ${r.status})${tail ? `: ${tail}` : ""}`);
  }
  if (!fs.existsSync(outPath)) throw new Error("full backend produced no output");

  return { output: outPath, source: fs.readFileSync(outPath, "utf8") };
}

module.exports = { deobfuscateFull, installed, toWin };
