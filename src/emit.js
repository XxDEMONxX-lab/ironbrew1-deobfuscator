"use strict";

const INDENT = "\t";

const PREC = {
  or: 1, and: 2,
  "<": 3, ">": 3, "<=": 3, ">=": 3, "~=": 3, "==": 3,
  "..": 4,
  "+": 5, "-": 5,
  "*": 6, "/": 6, "//": 6, "%": 6,
  "^": 8,
};
const UNARY_PREC = 7;
const ATOM = 100;
const RIGHT_ASSOC = new Set(["..", "^"]);

function exprPrec(node) {
  switch (node.type) {
    case "BinOp": return PREC[node.op];
    case "UnOp": return UNARY_PREC;
    case "IfExpr": return 0;
    default: return ATOM;
  }
}

function wrap(node, minPrec) {
  const s = emitExpr(node);
  return exprPrec(node) < minPrec ? `(${s})` : s;
}

function emitExpr(node) {
  switch (node.type) {
    case "Nil": return "nil";
    case "True": return "true";
    case "False": return "false";
    case "Number": return node.raw !== undefined ? node.raw : String(node.value);
    case "String": return node.raw;
    case "Vararg": return "...";
    case "Name": return node.name;
    case "Paren": return `(${emitExpr(node.expr)})`;
    case "IfExpr": {
      const c = node.clauses;
      let s = `if ${emitExpr(c[0].cond)} then ${emitExpr(c[0].value)}`;
      for (let i = 1; i < c.length; i++) s += ` elseif ${emitExpr(c[i].cond)} then ${emitExpr(c[i].value)}`;
      s += ` else ${emitExpr(node.elseExpr)}`;
      return s;
    }
    case "Function": return emitFunction(node);
    case "Table": return emitTable(node);
    case "BinOp": {
      const p = PREC[node.op];
      const rightAssoc = RIGHT_ASSOC.has(node.op);
      const left = wrap(node.left, rightAssoc ? p + 1 : p);
      const right = wrap(node.right, rightAssoc ? p : p + 1);
      return `${left} ${node.op} ${right}`;
    }
    case "UnOp": {
      if (node.op === "not") return `not ${wrap(node.expr, UNARY_PREC)}`;
      return `${node.op}${wrap(node.expr, UNARY_PREC)}`;
    }
    case "Index": {
      const obj = wrap(node.obj, ATOM);
      if (node.key.type === "String" && /^[A-Za-z_][A-Za-z0-9_]*$/.test(node.key.value)) {
        return `${obj}.${node.key.value}`;
      }
      return `${obj}[${emitExpr(node.key)}]`;
    }
    case "Call": {
      const fn = wrap(node.func, ATOM);
      return `${fn}(${node.args.map(emitExpr).join(", ")})`;
    }
    case "MethodCall": {
      const obj = wrap(node.obj, ATOM);
      return `${obj}:${node.name}(${node.args.map(emitExpr).join(", ")})`;
    }
    default:
      throw new Error(`emit: unknown expression type ${node.type}`);
  }
}

function emitTable(node) {
  if (node.fields.length === 0) return "{}";
  const parts = node.fields.map((f) => {
    if (f.kind === "item") return emitExpr(f.value);
    if (f.kind === "name") return `${f.key.value} = ${emitExpr(f.value)}`;
    return `[${emitExpr(f.key)}] = ${emitExpr(f.value)}`;
  });
  const inline = `{ ${parts.join(", ")} }`;
  if (inline.length <= 100) return inline;
  const pad = INDENT;
  return `{\n${parts.map((p) => pad + p + ",").join("\n")}\n}`;
}

function emitFunction(node) {
  const params = [...node.params];
  if (node.isVararg) params.push("...");
  return `function(${params.join(", ")})${emitBody(node.body)}`;
}

function emitBody(body, indentLevel) {
  if (body.length === 0) return " end";
  return "\n" + body.map((s) => emitStmt(s, (indentLevel || 0) + 1)).join("\n") + "\n" + INDENT.repeat(indentLevel || 0) + "end";
}

function emitBlock(body, level) {
  return "\n" + body.map((s) => emitStmt(s, level + 1)).join("\n") + "\n";
}

function emitStmt(node, level) {
  const ind = INDENT.repeat(level);
  switch (node.type) {
    case "Local": {
      const names = node.names.join(", ");
      if (!node.exprs || node.exprs.length === 0) return `${ind}local ${names}`;
      return `${ind}local ${names} = ${node.exprs.map(emitExpr).join(", ")}`;
    }
    case "LocalFunction":
      return `${ind}local function ${node.name}(${fnParams(node.func)})${emitBody(node.func.body, level)}`;
    case "FunctionStmt": {
      let name = node.base;
      for (const p of node.path) name += "." + p.name;
      if (node.method) name += ":" + node.method;
      return `${ind}function ${name}(${fnParams(node.func)})${emitBody(node.func.body, level)}`;
    }
    case "Assign":
      return `${ind}${node.targets.map(emitExpr).join(", ")} = ${node.exprs.map(emitExpr).join(", ")}`;
    case "CompoundAssign":
      return `${ind}${emitExpr(node.target)} ${node.op}= ${emitExpr(node.expr)}`;
    case "CallStmt":
      return ind + emitExpr(node.expr);
    case "Do":
      return `${ind}do${emitBlock(node.body, level)}${ind}end`;
    case "While":
      return `${ind}while ${emitExpr(node.cond)} do${emitBlock(node.body, level)}${ind}end`;
    case "Repeat":
      return `${ind}repeat${emitBlock(node.body, level)}${ind}until ${emitExpr(node.cond)}`;
    case "NumericFor": {
      const step = node.step ? `, ${emitExpr(node.step)}` : "";
      return `${ind}for ${node.name} = ${emitExpr(node.from)}, ${emitExpr(node.to)}${step} do${emitBlock(node.body, level)}${ind}end`;
    }
    case "GenericFor": {
      const names = node.names.join(", ");
      return `${ind}for ${names} in ${node.exprs.map(emitExpr).join(", ")} do${emitBlock(node.body, level)}${ind}end`;
    }
    case "If": {
      let out = "";
      node.clauses.forEach((cl, i) => {
        out += `${ind}${i === 0 ? "if" : "elseif"} ${emitExpr(cl.cond)} then${emitBlock(cl.body, level)}`;
      });
      if (node.elseBody) out += `${ind}else${emitBlock(node.elseBody, level)}`;
      out += `${ind}end`;
      return out;
    }
    case "Return":
      return node.exprs.length ? `${ind}return ${node.exprs.map(emitExpr).join(", ")}` : `${ind}return`;
    case "Break": return `${ind}break`;
    case "Continue": return `${ind}continue`;
    default:
      throw new Error(`emit: unknown statement type ${node.type}`);
  }
}

function fnParams(func) {
  const params = [...func.params];
  if (func.isVararg) params.push("...");
  return params.join(", ");
}

function emitChunk(chunk) {
  if (chunk.body.length === 0) return "";
  return chunk.body.map((s) => emitStmt(s, 0)).join("\n") + "\n";
}

function emitStatement(node, level = 0) {
  return emitStmt(node, level);
}

module.exports = { emitChunk, emitStmt: emitStatement, emitExpr, exprPrec };
