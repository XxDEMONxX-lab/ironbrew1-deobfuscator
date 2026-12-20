"use strict";

const { evalConst, UNKNOWN } = require("./fold");

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------
function isName(n, name) { return n && n.type === "Name" && n.name === name; }
function isNumber(n) { return n && n.type === "Number"; }

function clone(node) {
  if (node === null || typeof node !== "object") return node;
  if (Array.isArray(node)) return node.map(clone);
  const out = {};
  for (const k of Object.keys(node)) {
    if (k === "start" || k === "end") continue;
    out[k] = clone(node[k]);
  }
  return out;
}
function cloneStmts(list) { return list.map(clone); }


// Does `cond` compare `pc` with a constant using `op`? Returns the constant or null.
function stateCompare(cond, pc) {
  if (!cond || cond.type !== "BinOp") return null;
  const op = cond.op;
  if (!["==", "<", "<=", ">", ">=", "~="].includes(op)) return null;
  let c = null;
  if (isName(cond.left, pc) && isNumber(cond.right)) c = cond.right.value;
  else if (isName(cond.right, pc) && isNumber(cond.left)) { c = cond.left.value; }
  if (c === null) return null;
  return { op, value: c, reversed: isName(cond.right, pc) };
}

// ---------------------------------------------------------------------------
// detection
// ---------------------------------------------------------------------------
function gatherCompares(node, acc) {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) { for (const x of node) gatherCompares(x, acc); return; }
  if (node.type === "Function") return;
  if (node.type === "If") {
    for (const cl of node.clauses) {
      if (cl.cond && cl.cond.type === "BinOp" && cl.cond.op === "==") {
        const L = cl.cond.left, R = cl.cond.right;
        if (L.type === "Name" && R.type === "Number") acc.set(L.name, (acc.get(L.name) || 0) + 1);
        else if (R.type === "Name" && L.type === "Number") acc.set(R.name, (acc.get(R.name) || 0) + 1);
      }
    }
  }
  for (const k of Object.keys(node)) {
    if (k === "type" || k === "start" || k === "end") continue;
    gatherCompares(node[k], acc);
  }
}

function findPC(loop) {
  const acc = new Map();
  gatherCompares(loop.body, acc);
  let best = null, bestN = 1;
  for (const [name, n] of acc) if (n > bestN) { best = name; bestN = n; }
  return best;
}

function isMachineLoop(st) {
  if (st.type === "While") {
    if (st.cond.type === "True") return true;
    // while pc ~= K / pc > K
    const c = st.cond;
    if (c.type === "BinOp" && c.left.type === "Name" && c.right.type === "Number") return true;
    return false;
  }
  if (st.type === "Repeat") {
    const c = st.cond;
    if (c.type === "BinOp" && c.left.type === "Name" && c.right.type === "Number") return true;
    return false;
  }
  return false;
}

// ---------------------------------------------------------------------------
// block extraction from the dispatch tree
// ---------------------------------------------------------------------------
function collectBlocks(stmts, pc, blocks) {
  for (const st of stmts) {
    if (st.type === "If") parseDispatch(st, pc, blocks);
  }
}

function parseDispatch(st, pc, blocks) {
  for (const cl of st.clauses) {
    const cmp = stateCompare(cl.cond, pc);
    if (cmp && cmp.op === "==") {
      blocks.set(cmp.value, { body: cl.body });
    } else if (cmp && ["<", "<=", ">", ">="].includes(cmp.op)) {
      collectBlocks(cl.body, pc, blocks);
    }
    // other conditions are not part of the dispatch
  }
  if (st.elseBody) collectBlocks(st.elseBody, pc, blocks);
}

// ---------------------------------------------------------------------------
// block analysis: effects + a control-flow terminator
// ---------------------------------------------------------------------------
function targetName(t) { return t && t.type === "Name" ? t.name : null; }

function containsStateAssign(node, pc) {
  if (!node || typeof node !== "object") return false;
  if (Array.isArray(node)) return node.some((x) => containsStateAssign(x, pc));
  if (node.type === "Function") return false;
  if (node.type === "Assign" && targetName(node.targets[0]) === pc) return true;
  for (const k of Object.keys(node)) {
    if (k === "type" || k === "start" || k === "end") continue;
    if (containsStateAssign(node[k], pc)) return true;
  }
  return false;
}

// Analyze a straight-line sequence into [effects, terminator].
// terminator: {k:'goto',targets,exprs} | {k:'exit'} | {k:'ret'}
//           | {k:'branch',clauses:[{cond,effects,term}],els} | {k:'unsupported'} | {k:'none'}
function analyzeSeq(stmts, pc) {
  const effects = [];
  for (const st of stmts) {
    if (st.type === "Continue") return { effects, term: { k: "fallthrough" } };
    if (st.type === "Break") return { effects, term: { k: "exit" } };
    if (st.type === "Assign" && targetName(st.targets[0]) === pc) {
      return { effects, term: { k: "goto", targets: st.targets, exprs: st.exprs } };
    }
    if (st.type === "Return") { effects.push(st); return { effects, term: { k: "ret" } }; }
    if (st.type === "If") {
      if (!containsStateAssign(st, pc)) { effects.push(st); continue; }
      const clauses = [];
      let allTerm = true;
      for (const cl of st.clauses) {
        const sub = analyzeSeq(cl.body, pc);
        if (sub.term.k === "goto" || sub.term.k === "exit" || sub.term.k === "ret") {
          clauses.push({ cond: cl.cond, effects: sub.effects, term: sub.term });
        } else { allTerm = false; break; }
      }
      let els = null;
      if (allTerm) {
        if (st.elseBody) {
          const sub = analyzeSeq(st.elseBody, pc);
          if (sub.term.k === "goto" || sub.term.k === "exit" || sub.term.k === "ret") {
            els = { effects: sub.effects, term: sub.term };
          } else allTerm = false;
        } else allTerm = false;
      }
      if (allTerm) return { effects, term: { k: "branch", clauses, els } };
      return { effects, term: { k: "unsupported" } };
    }
    effects.push(st);
  }
  return { effects, term: { k: "none" } };
}

function collectStateNames(blocks, pc) {
  const names = new Set([pc]);
  for (const { body } of blocks.values()) {
    (function scan(node) {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) { for (const x of node) scan(x); return; }
      if (node.type === "Function") return;
      if (node.type === "Assign" && targetName(node.targets[0]) === pc) {
        for (const t of node.targets) { const n = targetName(t); if (n) names.add(n); }
      }
      for (const k of Object.keys(node)) {
        if (k === "type" || k === "start" || k === "end") continue;
        scan(node[k]);
      }
    })(body);
  }
  return [...names];
}

// ---------------------------------------------------------------------------
// initial state
// ---------------------------------------------------------------------------
function evalInit(preStmts, stateNames) {
  const env = new Map();
  const assign = (names, exprs) => {
    const vals = exprs.map((e) => evalConst(e, env));
    for (let i = 0; i < names.length; i++) {
      const n = names[i];
      if (!n) continue;
      if (i < vals.length && vals[i] !== UNKNOWN) env.set(n, vals[i]); else env.delete(n);
    }
  };
  for (const st of preStmts) {
    if (st.type === "Assign") assign(st.targets.map(targetName), st.exprs);
    else if (st.type === "Local") assign(st.names, st.exprs);
  }
  const state = new Map();
  for (const n of stateNames) {
    if (!env.has(n)) return null;
    state.set(n, env.get(n));
  }
  return state;
}

// ---------------------------------------------------------------------------
// CFG recovery
// ---------------------------------------------------------------------------
function stateKey(state, stateNames) {
  return stateNames.map((n) => state.get(n)).join(",");
}

function resolveTerm(term, state, pc, stateNames, push) {
  if (term.k === "goto") {
    const env = new Map(state);
    const next = new Map(state);
    for (let i = 0; i < term.targets.length; i++) {
      const name = targetName(term.targets[i]);
      if (!name || !stateNames.includes(name)) continue;
      const v = evalConst(term.exprs[i] || { type: "Nil" }, env);
      if (v === UNKNOWN || typeof v !== "number") throw new Error("unresolved transition");
      next.set(name, v);
    }
    const key = stateKey(next, stateNames);
    push(next);
    return { k: "goto", target: key };
  }
  if (term.k === "exit") return { k: "exit" };
  if (term.k === "ret") return { k: "ret" };
  if (term.k === "branch") {
    const clauses = term.clauses.map((cl) => ({
      cond: cl.cond,
      effects: cl.effects,
      term: resolveTerm(cl.term, state, pc, stateNames, push),
    }));
    const els = term.els ? { effects: term.els.effects, term: resolveTerm(term.els.term, state, pc, stateNames, push) } : null;
    return { k: "branch", clauses, els };
  }
  throw new Error("unsupported terminator");
}

function recover(blocks, pc, stateNames, initialState) {
  const nodes = new Map();
  const stack = [initialState];
  let failure = null;
  while (stack.length) {
    const state = stack.pop();
    const key = stateKey(state, stateNames);
    if (nodes.has(key)) continue;
    const node = { key, effects: [], term: null };
    nodes.set(key, node);
    const block = blocks.get(state.get(pc));
    if (!block) { node.term = { k: "exit" }; continue; }
    const { effects, term } = analyzeSeq(block.body, pc);
    node.effects = effects;
    try {
      node.term = resolveTerm(term, state, pc, stateNames, (ns) => stack.push(ns));
    } catch (e) { failure = `state ${state.get(pc)}: ${e.message}`; break; }
  }
  return { nodes, failure };
}

function termTargets(term, acc) {
  if (!term) return acc;
  if (term.k === "goto") acc.push(term.target);
  else if (term.k === "branch") {
    for (const cl of term.clauses) termTargets(cl.term, acc);
    if (term.els) termTargets(term.els.term, acc);
  }
  return acc;
}

function isAcyclic(nodes, entryKey) {
  const WHITE = 0, GRAY = 1, BLACK = 2;
  const color = new Map();
  let cyclic = false;
  function dfs(key) {
    color.set(key, GRAY);
    const node = nodes.get(key);
    if (node) for (const t of termTargets(node.term, [])) {
      if (!nodes.has(t)) continue;
      const c = color.get(t) || WHITE;
      if (c === GRAY) { cyclic = true; return; }
      if (c === WHITE) { dfs(t); if (cyclic) return; }
    }
    color.set(key, BLACK);
  }
  dfs(entryKey);
  return !cyclic;
}

// ---------------------------------------------------------------------------
// acyclic structuring (tree / duplication)
// ---------------------------------------------------------------------------
class StructFailure extends Error {}

function structureAcyclic(nodes, entryKey, budget) {
  let used = 0;
  function emitTerm(term, path) {
    if (!term) return [];
    if (term.k === "goto") return emitNode(term.target, path);
    if (term.k === "exit" || term.k === "ret") return [];
    if (term.k === "branch") {
      const clauses = term.clauses.map((cl) => ({
        cond: cl.cond,
        body: [...cloneStmts(cl.effects), ...emitTerm(cl.term, path)],
      }));
      let elseBody = null;
      if (term.els) {
        const eb = [...cloneStmts(term.els.effects), ...emitTerm(term.els.term, path)];
        elseBody = eb.length ? eb : null;
      }
      return [{ type: "If", clauses, elseBody }];
    }
    return [];
  }
  function emitNode(key, path) {
    const node = nodes.get(key);
    if (!node) return [];
    if (path.has(key)) throw new StructFailure("cycle while structuring");
    if (++used > budget) throw new StructFailure("budget exceeded");
    const nextPath = new Set(path); nextPath.add(key);
    return [...cloneStmts(node.effects), ...emitTerm(node.term, nextPath)];
  }
  return emitNode(entryKey, new Set());
}

// ---------------------------------------------------------------------------
// fallback: flatten the binary-search dispatch into a linear ladder
// ---------------------------------------------------------------------------
function flattenDispatch(stmts, pc) {
  const clauses = [];
  let elseBody = null;

  function walk(list) {
    for (const st of list) {
      if (st.type !== "If") continue;
      for (const cl of st.clauses) {
        const cmp = stateCompare(cl.cond, pc);
        if (cmp && cmp.op === "==") clauses.push({ cond: cl.cond, body: cl.body });
        else if (cmp && ["<", "<=", ">", ">="].includes(cmp.op)) walk(cl.body);
      }
      if (st.elseBody) walk(st.elseBody);
    }
  }
  walk(stmts);
  // Preserve a trailing `else` from the outer dispatch only if it does something meaningful.
  return clauses;
}

// ---------------------------------------------------------------------------
// dead state-initialisation cleanup
// ---------------------------------------------------------------------------
function namesUsed(node, names, acc) {
  if (!node || typeof node !== "object") return acc;
  if (Array.isArray(node)) { for (const x of node) namesUsed(x, names, acc); return acc; }
  if (node.type === "Name" && names.has(node.name)) acc.add(node.name);
  for (const k of Object.keys(node)) {
    if (k === "type" || k === "start" || k === "end") continue;
    const v = node[k];
    if (v && typeof v === "object") namesUsed(v, names, acc);
  }
  return acc;
}

// Remove assignments/local declarations of state variables that are no longer
// referenced anywhere after the machine was unflattened.
function pruneStateInit(stmts, upto, stateNames, remaining) {
  const used = new Set();
  namesUsed(remaining, stateNames, used);
  for (const st of stmts.slice(upto)) namesUsed(st, stateNames, used);
  if (used.size) return stmts;
  const out = [];
  for (let j = 0; j < stmts.length; j++) {
    const st = stmts[j];
    if (j < upto && st.type === "Assign" && st.targets.every((t) => t.type === "Name" && stateNames.has(t.name))) continue;
    if (j < upto && st.type === "Local" && st.names.some((n) => stateNames.has(n))) {
      const keep = st.names.filter((n) => !stateNames.has(n));
      if (keep.length === 0) continue;
      out.push({ ...st, names: keep, exprs: st.exprs.slice(0, keep.length) });
      continue;
    }
    out.push(st);
  }
  return out;
}

// ---------------------------------------------------------------------------
// driver: process a function body
// ---------------------------------------------------------------------------
function unflattenBlock(stmts, stats, opts) {
  const out = [];
  for (let i = 0; i < stmts.length; i++) {
    const st = stmts[i];
    if (isMachineLoop(st)) {
      const pc = findPC(st);
      if (pc) {
        const blocks = new Map();
        collectBlocks(st.body, pc, blocks);
        if (blocks.size >= 2) {
          const stateNames = collectStateNames(blocks, pc);
          const init = evalInit(stmts.slice(0, i), stateNames);
          if (init) {
            const { nodes, failure } = recover(blocks, pc, stateNames, init);
            const entryKey = stateKey(init, stateNames);
            let done = false;
            if (!failure && nodes.size > 1 && isAcyclic(nodes, entryKey)) {
              try {
                const structured = structureAcyclic(nodes, entryKey, opts.budget || 20000);
                if (structured.length) {
                  for (const s of structured) descend(s, stats, opts);
                  const names = new Set(stateNames);
                  const pruned = pruneStateInit(stmts.slice(0, i), i, names, structured);
                  out.length = 0;
                  out.push(...pruned, ...structured);
                  stats.unflattened++;
                  done = true;
                }
              } catch (e) { /* fall through */ }
            }
            if (!done) {
              // Only touch a loop we fully understood (recover() succeeded). If the
              // machine could not be recovered we leave it exactly as it was.
              if (!failure) {
                stats.fallback++;
                const flat = flattenDispatch(st.body, pc);
                if (flat && flat.length >= 2) {
                  st.body = [{ type: "If", clauses: flat, elseBody: null }];
                  stats.flattened++;
                }
              }
              descend(st, stats, opts);
              out.push(st);
              continue;
            }
            continue;
          }
        }
      }
    }
    // recurse into nested bodies / functions
    descend(st, stats, opts);
    out.push(st);
  }
  return out;
}

function descend(node, stats, opts) {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) { for (const x of node) descend(x, stats, opts); return; }
  if (node.type === "Function") { node.body = unflattenBlock(node.body, stats, opts); return; }
  for (const k of Object.keys(node)) {
    if (k === "type" || k === "start" || k === "end") continue;
    const v = node[k];
    if (v && typeof v === "object") descend(v, stats, opts);
  }
}

function unflattenChunk(chunk, opts = {}) {
  const stats = { unflattened: 0, fallback: 0, flattened: 0 };
  chunk.body = unflattenBlock(chunk.body, stats, opts);
  return stats;
}

module.exports = { unflattenChunk };
