# AGENTS.md

Repository guide for future agent sessions.

## What this is

`ironbrew1-deobfuscator` is a dependency-free Node.js static deobfuscator for
IronBrew1-protected Lua/Luau chunks. See `README.md` for the full description.

## Commands

```bash
npm test                                  # unit tests (no external deps)
LUAU_BIN=/path/to/luau npm test           # + semantic equivalence validation
node scripts/fetch-samples.js             # download the 14-sample corpus (~7 MB)
node bin/deobfuscate.js in.luau out.luau --stats
```

The Luau interpreter used for validation can be downloaded from
https://github.com/luau-lang/luau/releases (`luau-ubuntu.zip` -> `luau`).

## Architecture / data flow

```
lexer.js  -> parser.js (AST) -> fold.js -> unflatten.js -> emit.js
```

* `lexer.js` / `parser.js`: Luau subset (standard Lua + `continue`, compound
  assignment, `//`, long strings, varargs, method calls, type annotations).
* `fold.js`: sound constant folding. Only *read-only* tables are treated as
  constants (`collectReadOnlyTables`); mutable locals are deliberately not
  propagated, because that is unsound across loop iterations and closures.
* `unflatten.js`:
  * detect a machine loop (`while true` / `while pc ~= K` / `repeat .. until`),
  * pick the state variable (`findPC`) and its salt variables,
  * recover basic blocks from the binary-search dispatch,
  * `analyzeSeq` returns `[effects, terminator]` (goto/exit/ret/branch),
  * `recover` symbolic-executes the state transitions into a CFG,
  * `structureAcyclic` rebuilds `if`/`else`/sequence for acyclic CFGs
    (duplication is used for merges),
  * cyclic machines fall back to keeping the loop but flattening the dispatch
    (`flattenDispatch`).
* `emit.js`: precedence-aware pretty printer; output must re-parse to the same
  AST (`emit(parse(emit(parse(x)))) === emit(parse(x))`).

## Important invariants

* **Semantics first.** Any change to `fold.js`/`unflatten.js` must keep
  `LUAU_BIN=... node test/validate.js` at 14/14 passing.
* Never constant-propagate mutable locals/aliased tables.
* `emit.js` must always produce re-parseable output; run `npm test`.
* Large sample `.luau` files are git-ignored; use `scripts/fetch-samples.js`.

## Known limitations

This is a *static* deobfuscator. It does not emulate the IronBrew1 VM, so it
does not recover the original high-level program from the embedded bytecode.
Cyclic machines keep their loop but get a flattened dispatch. See README
"Scope and limitations".
