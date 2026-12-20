#!/usr/bin/env node
"use strict";
// Downloads a corpus of IronBrew1-protected samples used by test/validate.js.
// Source: https://github.com/ezmkmey/ironbrew1-deobfuscator

const fs = require("fs");
const path = require("path");
const https = require("https");

const BASE = "https://raw.githubusercontent.com/ezmkmey/ironbrew1-deobfuscator/HEAD/devert/samples/";
const FILES = [
  "blocks/1", "blocks/2", "setup/1", "proxy/1", "services/1", "closures/1",
  "errors/1", "calc/1", "text/1", "stackvm/1", "sim/1", "life/1", "json/1", "1k/1",
];

function get(url) {
  return new Promise((resolve, reject) => {
    https.get(url, (res) => {
      if (res.statusCode !== 200) { res.resume(); reject(new Error(`HTTP ${res.statusCode} for ${url}`)); return; }
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve(Buffer.concat(chunks)));
    }).on("error", reject);
  });
}

(async () => {
  const outDir = path.join(__dirname, "..", "samples");
  fs.mkdirSync(outDir, { recursive: true });
  for (const f of FILES) {
    const name = f.replace("/", "_") + ".luau";
    const dest = path.join(outDir, name);
    if (fs.existsSync(dest)) { console.log(`skip ${name}`); continue; }
    try {
      const buf = await get(BASE + f + ".luau");
      fs.writeFileSync(dest, buf);
      console.log(`fetched ${name} (${buf.length} bytes)`);
    } catch (e) { console.error(`failed ${name}: ${e.message}`); }
  }
})();
