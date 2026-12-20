"use strict";

const UNKNOWN = Symbol("ib.unknown");
const FOLD_TABLES = process.env.IB_NO_TABLES !== "1";
const READONLY = Symbol("ib.readonly");

// A table is safe to constant-fold only if every use of its name is a read of
// the form `name[...]`. If it is ever assigned into, aliased, or passed around,
// it could be mutated, so we do not treat it as a constant.
function collectReadOnlyTables(chunk) {
  const unsafe = new Set();
  const names = new Set();
  function visit(node, parent, key) {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) { for (const x of node) visit(x, parent, key); return; }
    if (node.type === "Name") {
      names.add(node.name);
      const safe = parent && parent.type === "Index" && parent.obj === node && !parent.__target;
      if (!safe) unsafe.add(node.name);
      return;
    }
    if (node.type === "Assign") {
      for (const t of node.targets) if (t.type === "Index") t.__target = true;
    }
    if (node.type === "CompoundAssign" && node.target.type === "Index") node.target.__target = true;
    for (const k of Object.keys(node)) {
      if (k === "type" || k === "start" || k === "end" || k === "__target") continue;
      visit(node[k], node, k);
    }
  }
  visit(chunk, null, null);
  const ro = new Set();
  for (const n of names) if (!unsafe.has(n)) ro.add(n);
  return ro;
}

// A constant Lua table. Keys are JS numbers or strings; values are Lua values.
class LuaTable {
  constructor() { this.__luaTable = true; this.map = new Map(); }
  get(k) { return this.map.get(k); }
  set(k, v) { this.map.set(k, v); }
  has(k) { return this.map.has(k); }
  arrayLength() {
    let n = 0;
    while (this.map.has(n + 1)) n++;
    return n;
  }
}

function truthy(v) { return v !== null && v !== undefined && v !== false; }

function luaMod(a, b) { return a - Math.floor(a / b) * b; }

function luaNumberToString(n) {
  if (Number.isInteger(n)) return String(n);
  return String(n);
}

function luaStringLiteral(s) {
  let out = '"';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    const code = s.charCodeAt(i);
    if (c === "\\") out += "\\\\";
    else if (c === '"') out += '\\"';
    else if (c === "\n") out += "\\n";
    else if (c === "\r") out += "\\r";
    else if (c === "\t") out += "\\t";
    else if (code < 32 || code === 127) out += "\\" + String(code).padStart(3, "0");
    else out += c;
  }
  return out + '"';
}

function constToAst(value) {
  if (value === null || value === undefined) return { type: "Nil" };
  if (value === true) return { type: "True" };
  if (value === false) return { type: "False" };
  if (typeof value === "number") {
    if (value < 0 || Object.is(value, -0)) {
      return { type: "UnOp", op: "-", expr: { type: "Number", value: -value, raw: luaNumberToString(-value) } };
    }
    return { type: "Number", value, raw: luaNumberToString(value) };
  }
  if (typeof value === "string") return { type: "String", value, raw: luaStringLiteral(value) };
  if (value instanceof LuaTable) {
    const fields = [];
    const keys = [...value.map.keys()].sort((a, b) => (typeof a === "number" && typeof b === "number" ? a - b : String(a) < String(b) ? -1 : 1));
    for (const k of keys) {
      const v = value.map.get(k);
      const vAst = constToAst(v);
      if (!vAst) continue;
      if (typeof k === "number") fields.push({ kind: "item", value: vAst });
      else fields.push({ kind: "name", key: { type: "String", value: k, raw: luaStringLiteral(k) }, value: vAst });
    }
    return { type: "Table", fields };
  }
  return null;
}

function evalConst(node, env) {
  switch (node.type) {
    case "Nil": return null;
    case "True": return true;
    case "False": return false;
    case "Number": return node.value;
    case "String": return node.value;
    case "Paren": return evalConst(node.expr, env);
    case "Vararg": return UNKNOWN;
    case "Name":
      return env && env.has(node.name) ? env.get(node.name) : UNKNOWN;
    case "Index": {
      const obj = evalConst(node.obj, env);
      const key = evalConst(node.key, env);
      if (obj === UNKNOWN || key === UNKNOWN) return UNKNOWN;
      if (obj instanceof LuaTable) return obj.has(key) ? obj.get(key) : UNKNOWN;
      return UNKNOWN;
    }
    case "UnOp": {
      const v = evalConst(node.expr, env);
      if (v === UNKNOWN) return UNKNOWN;
      if (node.op === "not") return !truthy(v);
      if (node.op === "-") return typeof v === "number" ? -v : UNKNOWN;
      if (node.op === "#") {
        if (typeof v === "string") return v.length;
        if (v instanceof LuaTable) return v.arrayLength();
        return UNKNOWN;
      }
      if (node.op === "~") return typeof v === "number" ? ~v : UNKNOWN;
      return UNKNOWN;
    }
    case "BinOp": {
      const op = node.op;
      if (op === "and" || op === "or") {
        const l = evalConst(node.left, env);
        if (l === UNKNOWN) return UNKNOWN;
        if (op === "and") return truthy(l) ? evalConst(node.right, env) : l;
        return truthy(l) ? l : evalConst(node.right, env);
      }
      const l = evalConst(node.left, env);
      const r = evalConst(node.right, env);
      if (l === UNKNOWN || r === UNKNOWN) return UNKNOWN;
      switch (op) {
        case "+": return typeof l === "number" && typeof r === "number" ? l + r : UNKNOWN;
        case "-": return typeof l === "number" && typeof r === "number" ? l - r : UNKNOWN;
        case "*": return typeof l === "number" && typeof r === "number" ? l * r : UNKNOWN;
        case "/": return typeof l === "number" && typeof r === "number" ? l / r : UNKNOWN;
        case "//": return typeof l === "number" && typeof r === "number" ? Math.floor(l / r) : UNKNOWN;
        case "%": return typeof l === "number" && typeof r === "number" ? luaMod(l, r) : UNKNOWN;
        case "^": return typeof l === "number" && typeof r === "number" ? Math.pow(l, r) : UNKNOWN;
        case "..":
          if ((typeof l === "string" || typeof l === "number") && (typeof r === "string" || typeof r === "number")) {
            return (typeof l === "number" ? luaNumberToString(l) : l) + (typeof r === "number" ? luaNumberToString(r) : r);
          }
          return UNKNOWN;
        case "==": return l === r;
        case "~=": return l !== r;
        case "<": return (typeof l === "number" && typeof r === "number") || (typeof l === "string" && typeof r === "string") ? l < r : UNKNOWN;
        case ">": return (typeof l === "number" && typeof r === "number") || (typeof l === "string" && typeof r === "string") ? l > r : UNKNOWN;
        case "<=": return (typeof l === "number" && typeof r === "number") || (typeof l === "string" && typeof r === "string") ? l <= r : UNKNOWN;
        case ">=": return (typeof l === "number" && typeof r === "number") || (typeof l === "string" && typeof r === "string") ? l >= r : UNKNOWN;
        default: return UNKNOWN;
      }
    }
    default: return UNKNOWN;
  }
}

// ---- algebraic simplification ----
function isNum(node, v) { return node.type === "Number" && node.value === v; }
function isBool(node, v) { return v ? node.type === "True" : node.type === "False"; }

function simplifyExpr(node) {
  if (node.type !== "BinOp" && node.type !== "UnOp" && node.type !== "Paren") return node;
  if (node.type === "Paren") {
    const inner = simplifyExpr(node.expr);
    node.expr = inner;
    return node;
  }
  if (node.type === "UnOp") {
    node.expr = simplifyExpr(node.expr);
    if (node.op === "-" && node.expr.type === "UnOp" && node.expr.op === "-") return node.expr.expr;
    return node;
  }
  const op = node.op;
  node.left = simplifyExpr(node.left);
  node.right = simplifyExpr(node.right);
  const L = node.left, R = node.right;
  if (op === "+") {
    if (isNum(L, 0)) return R;
    if (isNum(R, 0)) return L;
  } else if (op === "-") {
    if (isNum(R, 0)) return L;
  } else if (op === "*") {
    if (isNum(L, 1)) return R;
    if (isNum(R, 1)) return L;
  } else if (op === "and") {
    if (isBool(L, true)) return R;
    if (isBool(R, true)) return L;
  } else if (op === "or") {
    if (isBool(L, false)) return R;
    if (isBool(R, false)) return L;
  }
  return node;
}

// ---- folding walker ----
function foldExpr(node, env) {
  switch (node.type) {
    case "Paren": {
      node.expr = foldExpr(node.expr, env);
      const v = evalConst(node.expr, env);
      if (v !== UNKNOWN) { const a = constToAst(v); if (a) return a; }
      return node;
    }
    case "UnOp": {
      node.expr = foldExpr(node.expr, env);
      const v = evalConst(node, env);
      if (v !== UNKNOWN) { const a = constToAst(v); if (a) return a; }
      return simplifyExpr(node);
    }
    case "BinOp": {
      node.left = foldExpr(node.left, env);
      node.right = foldExpr(node.right, env);
      const v = evalConst(node, env);
      if (v !== UNKNOWN) { const a = constToAst(v); if (a) return a; }
      return simplifyExpr(node);
    }
    case "Index": {
      node.obj = foldExpr(node.obj, env);
      node.key = foldExpr(node.key, env);
      if (!FOLD_TABLES) return node;
      const v = evalConst(node, env);
      if (v !== UNKNOWN) { const a = constToAst(v); if (a) return a; }
      return node;
    }
    case "Call":
      node.func = foldExpr(node.func, env);
      node.args = node.args.map((a) => foldExpr(a, env));
      return node;
    case "MethodCall":
      node.obj = foldExpr(node.obj, env);
      node.args = node.args.map((a) => foldExpr(a, env));
      return node;
    case "Table":
      node.fields = node.fields.map((f) => {
        if (f.kind === "item") return { kind: "item", value: foldExpr(f.value, env) };
        return { kind: f.kind, key: f.key ? foldExpr(f.key, env) : undefined, value: foldExpr(f.value, env) };
      });
      return node;
    case "Function":
      node.body = foldBlock(node.body, new Map(env));
      return node;
    case "Name":
      return node;
    default:
      return node;
  }
}

function tableFromLiteral(node, env) {
  if (node.type !== "Table") return null;
  const t = new LuaTable();
  let idx = 1;
  for (const f of node.fields) {
    if (f.kind === "item") {
      const v = evalConst(f.value, env);
      if (v === UNKNOWN) return null;
      t.set(idx++, v);
    } else {
      const k = evalConst(f.key, env);
      const v = evalConst(f.value, env);
      if (k === UNKNOWN || v === UNKNOWN) return null;
      t.set(k, v);
    }
  }
  return t;
}

function foldBlock(stmts, env) {
  for (const st of stmts) foldStmt(st, env);
  return stmts;
}

function foldStmt(st, env) {
  switch (st.type) {
    case "Local": {
      st.exprs = st.exprs.map((e) => foldExpr(e, env));
      for (let i = 0; i < st.names.length; i++) {
        const name = st.names[i];
        env.delete(name);
        if (i < st.exprs.length && FOLD_TABLES) {
          const ro = env.get(READONLY);
          if (ro && ro.has(name)) {
            const t = tableFromLiteral(st.exprs[i], env);
            if (t) env.set(name, t);
          }
        }
      }
      return;
    }
    case "LocalFunction":
      env.delete(st.name);
      st.func.body = foldBlock(st.func.body, new Map(env));
      return;
    case "FunctionStmt":
      st.func.body = foldBlock(st.func.body, new Map(env));
      return;
    case "Assign": {
      st.exprs = st.exprs.map((e) => foldExpr(e, env));
      for (const t of st.targets) if (t.type === "Name") env.delete(t.name);
      return;
    }
    case "CompoundAssign":
      st.expr = foldExpr(st.expr, env);
      if (st.target.type === "Name") env.delete(st.target.name);
      return;
    case "CallStmt":
      st.expr = foldExpr(st.expr, env);
      return;
    case "Do":
      st.body = foldBlock(st.body, new Map(env));
      return;
    case "While":
      st.cond = foldExpr(st.cond, env);
      st.body = foldBlock(st.body, new Map(env));
      return;
    case "Repeat":
      st.body = foldBlock(st.body, new Map(env));
      st.cond = foldExpr(st.cond, env);
      return;
    case "NumericFor":
      st.from = foldExpr(st.from, env);
      st.to = foldExpr(st.to, env);
      if (st.step) st.step = foldExpr(st.step, env);
      { const child = new Map(env); child.delete(st.name); st.body = foldBlock(st.body, child); }
      return;
    case "GenericFor":
      st.exprs = st.exprs.map((e) => foldExpr(e, env));
      { const child = new Map(env); for (const n of st.names) child.delete(n); st.body = foldBlock(st.body, child); }
      return;
    case "If": {
      for (const cl of st.clauses) { cl.cond = foldExpr(cl.cond, env); cl.body = foldBlock(cl.body, new Map(env)); }
      if (st.elseBody) st.elseBody = foldBlock(st.elseBody, new Map(env));
      return;
    }
    case "Return":
      st.exprs = st.exprs.map((e) => foldExpr(e, env));
      return;
    default:
      return;
  }
}

function foldChunk(chunk) {
  const env = new Map();
  env.set(READONLY, collectReadOnlyTables(chunk));
  chunk.body = foldBlock(chunk.body, env);
  return chunk;
}

module.exports = {
  UNKNOWN, LuaTable, evalConst, constToAst, foldChunk, foldExpr, foldBlock,
  simplifyExpr, truthy, luaMod, luaNumberToString, luaStringLiteral,
};
