"use strict";

const { tokenize } = require("./lexer");
const { parse } = require("./parser");
const { emitChunk, emitStmt, emitExpr } = require("./emit");
const { foldChunk } = require("./fold");
const { unflattenChunk } = require("./unflatten");
const { deobfuscateFull, installed: fullBackendInstalled } = require("./full");

/**
 * Deobfuscate an IronBrew1-protected Lua/Luau chunk.
 *
 * @param {string} source   the obfuscated source
 * @param {object} [options]
 * @param {boolean} [options.foldOnly=false]  only run the constant folder
 * @param {number}  [options.budget=20000]    max basic blocks emitted per machine
 * @returns {{code:string, stats:object, ast:object}}
 */
function deobfuscate(source, options = {}) {
  const ast = parse(source);
  foldChunk(ast);
  let stats = { unflattened: 0, fallback: 0, flattened: 0 };
  if (!options.foldOnly) stats = unflattenChunk(ast, { budget: options.budget || 20000 });
  const code = emitChunk(ast);
  return { code, ast, stats };
}

module.exports = {
  deobfuscate,
  deobfuscateFull,
  fullBackendInstalled,
  tokenize,
  parse,
  emitChunk,
  emitStmt,
  emitExpr,
  foldChunk,
  unflattenChunk,
};
