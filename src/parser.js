"use strict";

const { tokenize } = require("./lexer");

class ParseError extends Error {
  constructor(msg, tok) {
    super(`parse error at ${tok.line}:${tok.col}: ${msg} (got ${JSON.stringify(tok.value)})`);
    this.name = "ParseError";
    this.token = tok;
  }
}

const BIN_PREC = {
  or: [1, 1],
  and: [2, 2],
  "<": [3, 3], ">": [3, 3], "<=": [3, 3], ">=": [3, 3], "~=": [3, 3], "==": [3, 3],
  "..": [4, 4], // right associative handled below
  "+": [5, 5], "-": [5, 5],
  "*": [6, 6], "/": [6, 6], "//": [6, 6], "%": [6, 6],
  "^": [8, 8], // right associative
};
const RIGHT_ASSOC = new Set(["..", "^"]);
const UNARY_PREC = 7;

class Parser {
  constructor(source) {
    this.source = source;
    this.tokens = tokenize(source);
    this.pos = 0;
  }

  peek(k = 0) { return this.tokens[this.pos + k]; }
  next() { return this.tokens[this.pos++]; }
  // string tokens carry their unquoted contents in `value`, so a literal like
  // ")" must never satisfy a punctuation check.
  is(value, k = 0) { const t = this.peek(k); return t.type !== "eof" && t.type !== "string" && t.value === value; }
  isType(type, k = 0) { return this.peek(k).type === type; }
  expect(value) {
    const t = this.peek();
    if (t.value !== value || t.type === "eof" || t.type === "string") throw new ParseError(`expected '${value}'`, t);
    return this.next();
  }
  eat(value) { if (this.is(value)) { return this.next(); } return null; }

  // ---- entry ----
  parseChunk() {
    const body = this.parseBlock();
    if (!this.isType("eof")) throw new ParseError("expected end of input", this.peek());
    return { type: "Chunk", body };
  }

  parseBlock(terminators = new Set(["end", "else", "elseif", "until"])) {
    const body = [];
    while (true) {
      const t = this.peek();
      if (t.type === "eof") break;
      if (terminators.has(t.value) && t.type === "keyword") break;
      if (this.is(";")) { this.next(); continue; }
      if (this.is("return")) { body.push(this.parseReturn()); break; }
      const st = this.parseStatement();
      if (st) body.push(st);
    }
    return body;
  }

  // ---- statements ----
  parseStatement() {
    const t = this.peek();
    const start = t.start;
    if (t.type === "keyword") {
      switch (t.value) {
        case "local": return this.parseLocal();
        case "function": return this.parseFunctionStmt();
        case "if": return this.parseIf();
        case "while": return this.parseWhile();
        case "repeat": return this.parseRepeat();
        case "for": return this.parseFor();
        case "do": {
          this.next();
          const body = this.parseBlock();
          this.expect("end");
          return { type: "Do", body, start, end: this.tokens[this.pos - 1].end };
        }
        case "return": return this.parseReturn();
        case "break": this.next(); this.eat(";"); return { type: "Break", start, end: this.tokens[this.pos - 1].end };
        case "continue": this.next(); this.eat(";"); return { type: "Continue", start, end: this.tokens[this.pos - 1].end };
        default: break;
      }
    }
    // expression statement: assignment or call
    return this.parseExprStatement();
  }

  parseLocal() {
    const start = this.next().start; // local
    if (this.is("function")) {
      this.next();
      const name = this.expectName().value;
      const func = this.parseFunctionBody(start);
      return { type: "LocalFunction", name, func, start, end: func.end };
    }
    const names = [];
    do {
      const name = this.expectName();
      // optional type annotation
      if (this.is(":")) { this.next(); this.skipType(); }
      // optional attribute <const>/<close>
      if (this.is("<")) { this.next(); this.expectName(); this.expect(">"); }
      names.push(name.value);
    } while (this.eat(","));
    let exprs = [];
    if (this.eat("=")) exprs = this.parseExprList();
    return { type: "Local", names, exprs, start, end: this.tokens[this.pos - 1].end };
  }

  parseFunctionStmt() {
    const start = this.next().start; // function
    const base = this.expectName().value;
    const path = [];
    let method = null;
    while (this.is(".")) { this.next(); path.push({ kind: "dot", name: this.expectName().value }); }
    if (this.is(":")) { this.next(); method = this.expectName().value; }
    const func = this.parseFunctionBody(start);
    return { type: "FunctionStmt", base, path, method, func, start, end: func.end };
  }

  parseFunctionBody(start) {
    this.expect("(");
    const params = [];
    let isVararg = false;
    if (!this.is(")")) {
      do {
        if (this.is("...")) { this.next(); isVararg = true; break; }
        const name = this.expectName();
        if (this.is(":")) { this.next(); this.skipType(); }
        params.push(name.value);
      } while (this.eat(","));
    }
    this.expect(")");
    if (this.is(":")) { this.next(); this.skipType(); } // return type
    const body = this.parseBlock();
    const endTok = this.expect("end");
    return { type: "Function", params, isVararg, body, start, end: endTok.end };
  }

  parseIf() {
    const start = this.next().start; // if
    const clauses = [];
    const cond = this.parseExpr();
    this.expect("then");
    let body = this.parseBlock();
    clauses.push({ cond, body });
    let elseBody = null;
    while (true) {
      if (this.is("elseif")) {
        this.next();
        const c = this.parseExpr();
        this.expect("then");
        const b = this.parseBlock();
        clauses.push({ cond: c, body: b });
        continue;
      }
      if (this.is("else")) {
        this.next();
        elseBody = this.parseBlock();
        continue;
      }
      break;
    }
    const endTok = this.expect("end");
    return { type: "If", clauses, elseBody, start, end: endTok.end };
  }

  parseWhile() {
    const start = this.next().start;
    const cond = this.parseExpr();
    this.expect("do");
    const body = this.parseBlock();
    const endTok = this.expect("end");
    return { type: "While", cond, body, start, end: endTok.end };
  }

  parseRepeat() {
    const start = this.next().start;
    const body = this.parseBlock(new Set(["until"]));
    this.expect("until");
    const cond = this.parseExpr();
    return { type: "Repeat", body, cond, start, end: cond.end };
  }

  parseFor() {
    const start = this.next().start;
    const first = this.expectName();
    if (this.is("=")) {
      this.next();
      const from = this.parseExpr();
      this.expect(",");
      const to = this.parseExpr();
      let step = null;
      if (this.eat(",")) step = this.parseExpr();
      this.expect("do");
      const body = this.parseBlock();
      const endTok = this.expect("end");
      return { type: "NumericFor", name: first.value, from, to, step, body, start, end: endTok.end };
    }
    const names = [first.value];
    while (this.eat(",")) {
      names.push(this.expectName().value);
      if (this.is(":")) { this.next(); this.skipType(); }
    }
    this.expect("in");
    const exprs = this.parseExprList();
    this.expect("do");
    const body = this.parseBlock();
    const endTok = this.expect("end");
    return { type: "GenericFor", names, exprs, body, start, end: endTok.end };
  }

  parseReturn() {
    const start = this.next().start;
    let exprs = [];
    const t = this.peek();
    if (!(t.type === "eof" || (t.type === "keyword" && ["end", "else", "elseif", "until"].includes(t.value)) || t.value === ";")) {
      exprs = this.parseExprList();
    }
    this.eat(";");
    return { type: "Return", exprs, start, end: this.tokens[this.pos - 1].end };
  }

  parseExprStatement() {
    const start = this.peek().start;
    const first = this.parseSuffixed();
    if (this.is("=") || this.is(",")) {
      const targets = [first];
      while (this.eat(",")) targets.push(this.parseSuffixed());
      this.expect("=");
      const exprs = this.parseExprList();
      return { type: "Assign", targets, exprs, start, end: this.tokens[this.pos - 1].end };
    }
    const compound = this.peek();
    if (compound.type === "op" && ["+=", "-=", "*=", "/=", "%=", "^=", "..=", "//="].includes(compound.value)) {
      this.next();
      const expr = this.parseExpr();
      return { type: "CompoundAssign", target: first, op: compound.value.slice(0, -1), expr, start, end: this.tokens[this.pos - 1].end };
    }
    if (first.type !== "Call" && first.type !== "MethodCall") throw new ParseError("expected assignment or call", this.peek());
    return { type: "CallStmt", expr: first, start, end: first.end };
  }

  // ---- expressions ----
  parseExprList() {
    const list = [this.parseExpr()];
    while (this.eat(",")) list.push(this.parseExpr());
    return list;
  }

  parseExpr(minPrec = 0) {
    let left = this.parseUnary();
    while (true) {
      const t = this.peek();
      if (t.type !== "op" && t.type !== "keyword") break;
      const prec = BIN_PREC[t.value];
      if (!prec || prec[0] < minPrec) break;
      this.next();
      const rightAssoc = RIGHT_ASSOC.has(t.value);
      const right = this.parseExpr(rightAssoc ? prec[1] : prec[1] + 1);
      left = { type: "BinOp", op: t.value, left, right, start: left.start, end: right.end };
    }
    return left;
  }

  parseUnary() {
    const t = this.peek();
    if ((t.type === "op" && (t.value === "-" || t.value === "#" || t.value === "~")) ||
        (t.type === "keyword" && t.value === "not")) {
      this.next();
      const expr = this.parseExpr(UNARY_PREC);
      return { type: "UnOp", op: t.value, expr, start: t.start, end: expr.end };
    }
    return this.parseSimple();
  }

  parseSimple() {
    const t = this.peek();
    switch (t.type) {
      case "number": this.next(); return { type: "Number", value: t.value, raw: t.raw, start: t.start, end: t.end };
      case "string": this.next(); return { type: "String", value: t.value, raw: t.raw, start: t.start, end: t.end };
      case "keyword":
        if (t.value === "nil") { this.next(); return { type: "Nil", start: t.start, end: t.end }; }
        if (t.value === "true") { this.next(); return { type: "True", start: t.start, end: t.end }; }
        if (t.value === "false") { this.next(); return { type: "False", start: t.start, end: t.end }; }
        if (t.value === "function") { this.next(); return this.parseFunctionBody(t.start); }
        if (t.value === "if") { this.next(); return this.parseIfExpr(t.start); }
        break;
      case "op":
        if (t.value === "...") { this.next(); return { type: "Vararg", start: t.start, end: t.end }; }
        if (t.value === "{") return this.parseTable();
        if (t.value === "(") return this.parseSuffixed();
        break;
      case "name":
        return this.parseSuffixed();
      default: break;
    }
    throw new ParseError("unexpected token in expression", t);
  }

  // Luau if-expression: `if cond then a [elseif cond then b]* [else c] end`
  parseIfExpr(start) {
    const clauses = [];
    let cond = this.parseExpr();
    this.expect("then");
    clauses.push({ cond, value: this.parseExpr() });
    while (this.is("elseif")) {
      this.next();
      cond = this.parseExpr();
      this.expect("then");
      clauses.push({ cond, value: this.parseExpr() });
    }
    if (!this.is("else")) throw new ParseError("expected 'else' in if-expression", this.peek());
    this.next();
    const elseExpr = this.parseExpr();
    return { type: "IfExpr", clauses, elseExpr, start, end: elseExpr.end };
  }

  parsePrimary() {
    const t = this.peek();
    if (t.type === "name") { this.next(); return { type: "Name", name: t.value, start: t.start, end: t.end }; }
    if (t.value === "(") {
      this.next();
      const expr = this.parseExpr();
      const close = this.expect(")");
      return { type: "Paren", expr, start: t.start, end: close.end };
    }
    throw new ParseError("expected prefix expression", t);
  }

  parseSuffixed() {
    let expr = this.parsePrimary();
    while (true) {
      if (this.is(".")) {
        this.next();
        const name = this.expectName();
        expr = { type: "Index", obj: expr, key: { type: "String", value: name.value, raw: JSON.stringify(name.value), start: name.start, end: name.end }, start: expr.start, end: name.end };
      } else if (this.is("[")) {
        this.next();
        const key = this.parseExpr();
        const close = this.expect("]");
        expr = { type: "Index", obj: expr, key, start: expr.start, end: close.end };
      } else if (this.is(":")) {
        this.next();
        const name = this.expectName();
        const args = this.parseArgs();
        expr = { type: "MethodCall", obj: expr, name: name.value, args, start: expr.start, end: this.tokens[this.pos - 1].end };
      } else if (this.is("(") || this.is("{") || this.isType("string")) {
        const args = this.parseArgs();
        expr = { type: "Call", func: expr, args, start: expr.start, end: this.tokens[this.pos - 1].end };
      } else break;
    }
    return expr;
  }

  parseArgs() {
    if (this.isType("string")) { const s = this.next(); return [{ type: "String", value: s.value, raw: s.raw, start: s.start, end: s.end }]; }
    if (this.is("{")) return [this.parseTable()];
    this.expect("(");
    const args = [];
    if (!this.is(")")) {
      do { args.push(this.parseExpr()); } while (this.eat(","));
    }
    this.expect(")");
    return args;
  }

  parseTable() {
    const start = this.expect("{").start;
    const fields = [];
    while (!this.is("}")) {
      if (this.is("[")) {
        this.next();
        const key = this.parseExpr();
        this.expect("]");
        this.expect("=");
        const value = this.parseExpr();
        fields.push({ kind: "index", key, value });
      } else if (this.isType("name") && this.peek(1).value === "=") {
        const key = this.next();
        this.next(); // =
        const value = this.parseExpr();
        fields.push({ kind: "name", key: { type: "String", value: key.value, raw: JSON.stringify(key.value), start: key.start, end: key.end }, value });
      } else {
        fields.push({ kind: "item", value: this.parseExpr() });
      }
      if (!this.eat(",") && !this.eat(";")) break;
    }
    const close = this.expect("}");
    return { type: "Table", fields, start, end: close.end };
  }

  // ---- helpers ----
  expectName() {
    const t = this.peek();
    if (t.type !== "name") throw new ParseError("expected name", t);
    return this.next();
  }

  // Skip a type annotation (Luau). Best-effort, supports common forms.
  skipType() {
    const startPos = this.pos;
    this.skipTypeUnion();
    if (this.pos === startPos) throw new ParseError("expected type", this.peek());
  }

  skipTypeUnion() {
    this.skipTypeIntersection();
    while (this.is("|")) { this.next(); this.skipTypeIntersection(); }
  }
  skipTypeIntersection() {
    this.skipTypeSuffix();
    while (this.is("&")) { this.next(); this.skipTypeSuffix(); }
  }
  skipTypeSuffix() {
    this.skipTypePrimary();
    while (this.is("?")) this.next();
  }
  skipTypePrimary() {
    const t = this.peek();
    if (t.value === "(") {
      // could be a parenthesised type or function type; consume balanced
      this.next();
      let depth = 1;
      while (depth > 0) {
        const x = this.next();
        if (x.type === "eof") throw new ParseError("unterminated type", x);
        if (x.value === "(") depth++;
        else if (x.value === ")") depth--;
      }
      if (this.is("->")) { this.next(); this.skipTypeSuffix(); }
      return;
    }
    if (t.value === "{") {
      let depth = 0;
      do {
        const x = this.next();
        if (x.type === "eof") throw new ParseError("unterminated type", x);
        if (x.value === "{") depth++;
        else if (x.value === "}") depth--;
      } while (depth > 0);
      return;
    }
    if (t.type === "name" || t.type === "keyword") {
      this.next();
      while (this.is(".")) { this.next(); this.expectName(); }
      if (this.is("<")) {
        let depth = 0;
        do {
          const x = this.next();
          if (x.type === "eof") throw new ParseError("unterminated type", x);
          if (x.value === "<") depth++;
          else if (x.value === ">") depth--;
        } while (depth > 0);
      }
      if (this.is("->")) { this.next(); this.skipTypeSuffix(); }
      return;
    }
    throw new ParseError("expected type", t);
  }
}

function parse(source) {
  return new Parser(source).parseChunk();
}

module.exports = { parse, parseChunk: parse, Parser, ParseError };
