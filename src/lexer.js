"use strict";

const KEYWORDS = new Set([
  "and", "break", "do", "else", "elseif", "end", "false", "for", "function",
  "if", "in", "local", "nil", "not", "or", "repeat", "return", "then", "true",
  "until", "while", "continue",
]);

const THREE = ["...", "..=", "//="];
const TWO = ["..", "==", "~=", "<=", ">=", "+=", "-=", "*=", "/=", "%=", "^=", "//", "::"];
const ONE = "+-*/%^#=<>(){}[];:,.";

class LexError extends Error {
  constructor(msg, line, col) {
    super(`lex error at ${line}:${col}: ${msg}`);
    this.name = "LexError";
    this.line = line;
    this.col = col;
  }
}

function isDigit(c) { return c >= 48 && c <= 57; }
function isHex(c) { return (c >= 48 && c <= 57) || (c >= 65 && c <= 70) || (c >= 97 && c <= 102); }
function isAlpha(c) { return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95; }
function isAlnum(c) { return isAlpha(c) || isDigit(c); }

function decodeString(raw) {
  // raw includes surrounding quotes or long-bracket delimiters
  if (raw.startsWith("[")) {
    const m = /^\[(=*)\[/.exec(raw);
    const eq = m[1];
    return raw.slice(2 + eq.length, raw.length - (2 + eq.length));
  }
  const q = raw[0];
  const body = raw.slice(1, -1);
  let out = "";
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c !== "\\") { out += c; continue; }
    const n = body[++i];
    switch (n) {
      case "n": out += "\n"; break;
      case "t": out += "\t"; break;
      case "r": out += "\r"; break;
      case "a": out += "\x07"; break;
      case "b": out += "\b"; break;
      case "f": out += "\f"; break;
      case "v": out += "\v"; break;
      case "\\": out += "\\"; break;
      case '"': out += '"'; break;
      case "'": out += "'"; break;
      case "\n": out += "\n"; break;
      case "x": {
        const h = body.slice(i + 1, i + 3);
        out += String.fromCharCode(parseInt(h, 16));
        i += 2;
        break;
      }
      case "z": {
        while (i + 1 < body.length && /\s/.test(body[i + 1])) i++;
        break;
      }
      case "u": {
        if (body[i + 1] === "{") {
          const end = body.indexOf("}", i + 2);
          out += String.fromCodePoint(parseInt(body.slice(i + 2, end), 16));
          i = end;
        } else out += "u";
        break;
      }
      default:
        if (n >= "0" && n <= "9") {
          let d = n;
          while (d.length < 3 && i + 1 < body.length && body[i + 1] >= "0" && body[i + 1] <= "9") {
            d += body[++i];
          }
          out += String.fromCharCode(parseInt(d, 10));
        } else out += n;
    }
  }
  return out;
}

function tokenize(source) {
  const tokens = [];
  const len = source.length;
  let i = 0;
  let line = 1;
  let col = 1;

  function advance(n = 1) {
    for (let k = 0; k < n; k++) {
      if (source[i] === "\n") { line++; col = 1; } else col++;
      i++;
    }
  }
  function push(type, value, start, startLine, startCol, raw) {
    tokens.push({ type, value, raw: raw === undefined ? source.slice(start, i) : raw, start, end: i, line: startLine, col: startCol });
  }

  while (i < len) {
    const c = source.charCodeAt(i);

    // whitespace
    if (c === 32 || c === 9 || c === 10 || c === 13 || c === 11 || c === 12) { advance(); continue; }

    const startLine = line, startCol = col, start = i;

    // comments
    if (c === 45 && source.charCodeAt(i + 1) === 45) { // "--"
      advance(2);
      const longOpen = /^\[(=*)\[/.exec(source.slice(i));
      if (longOpen) {
        const close = "]" + longOpen[1] + "]";
        const end = source.indexOf(close, i + longOpen[0].length);
        advance((end < 0 ? len : end + close.length) - i);
      } else {
        while (i < len && source.charCodeAt(i) !== 10) advance();
      }
      continue;
    }

    // long strings
    if (c === 91) { // "["
      const longOpen = /^\[(=*)\[/.exec(source.slice(i));
      if (longOpen) {
        const close = "]" + longOpen[1] + "]";
        const end = source.indexOf(close, i + longOpen[0].length);
        if (end < 0) throw new LexError("unterminated long string", startLine, startCol);
        advance(end + close.length - i);
        const raw = source.slice(start, i);
        push("string", decodeString(raw), start, startLine, startCol, raw);
        continue;
      }
    }

    // quoted strings
    if (c === 34 || c === 39) {
      const quote = source[i];
      advance();
      let closed = false;
      while (i < len) {
        const ch = source[i];
        if (ch === "\\") { advance(2); continue; }
        if (ch === quote) { advance(); closed = true; break; }
        if (ch === "\n") throw new LexError("unterminated string", startLine, startCol);
        advance();
      }
      if (!closed) throw new LexError("unterminated string", startLine, startCol);
      const raw = source.slice(start, i);
      push("string", decodeString(raw), start, startLine, startCol, raw);
      continue;
    }

    // numbers
    if (isDigit(c) || (c === 46 && isDigit(source.charCodeAt(i + 1)))) {
      if (c === 48 && (source[i + 1] === "x" || source[i + 1] === "X")) {
        advance(2);
        while (i < len && (isHex(source.charCodeAt(i)) || source[i] === "_")) advance();
        push("number", Number(source.slice(start, i).replace(/_/g, "")), start, startLine, startCol);
        continue;
      }
      if (c === 48 && (source[i + 1] === "b" || source[i + 1] === "B")) {
        advance(2);
        while (i < len && (source[i] === "0" || source[i] === "1" || source[i] === "_")) advance();
        const bits = source.slice(start + 2, i).replace(/_/g, "");
        push("number", parseInt(bits, 2), start, startLine, startCol);
        continue;
      }
      while (i < len && (isDigit(source.charCodeAt(i)) || source[i] === "_")) advance();
      if (i < len && source[i] === "." && source[i + 1] !== ".") {
        advance();
        while (i < len && (isDigit(source.charCodeAt(i)) || source[i] === "_")) advance();
      }
      if (i < len && (source[i] === "e" || source[i] === "E")) {
        advance();
        if (source[i] === "+" || source[i] === "-") advance();
        while (i < len && isDigit(source.charCodeAt(i))) advance();
      }
      push("number", Number(source.slice(start, i).replace(/_/g, "")), start, startLine, startCol);
      continue;
    }

    // names / keywords
    if (isAlpha(c)) {
      while (i < len && isAlnum(source.charCodeAt(i))) advance();
      const word = source.slice(start, i);
      push(KEYWORDS.has(word) ? "keyword" : "name", word, start, startLine, startCol);
      continue;
    }

    // operators
    const three = source.slice(i, i + 3);
    if (THREE.includes(three)) { advance(3); push("op", three, start, startLine, startCol); continue; }
    const two = source.slice(i, i + 2);
    if (TWO.includes(two)) { advance(2); push("op", two, start, startLine, startCol); continue; }
    if (ONE.includes(source[i])) { const ch = source[i]; advance(); push("op", ch, start, startLine, startCol); continue; }

    throw new LexError(`unexpected character ${JSON.stringify(source[i])}`, startLine, startCol);
  }

  tokens.push({ type: "eof", value: "<eof>", raw: "", start: i, end: i, line, col });
  return tokens;
}

module.exports = { tokenize, decodeString, KEYWORDS, LexError };
