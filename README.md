# ironbrew1-deobfuscator

A pure-JavaScript static deobfuscator for **IronBrew1** (the Lua/Luau VM obfuscator).
It parses Luau, decodes IronBrew1's constant encoding, removes its control-flow
flattening, and re-emits clean, semantically-equivalent Luau — with no external
dependencies and no native binaries.

```bash
node bin/deobfuscate.js protected.luau deobfuscated.luau --stats
```

```
deobfuscate: unflattened=42 fallback=40 flattenedDispatch=40
deobfuscate: wrote deobfuscated.luau (26839 lines, was 2)
```

---

## What IronBrew1 does

IronBrew1 turns a Lua/Luau chunk into a virtual machine plus encoded bytecode.
The visible structure is:

* a constant pool `local bi = { ... }`;
* a set of runtime helpers stored in a table (`bj[...] = function(...) ... end`);
* one or more **flattened state machines**: a `while true do` (or
  `repeat ... until`) loop whose body is a binary-search dispatch on a program
  counter, where every transition is arithmetic encoded with `bi` and a second
  "salt" variable, e.g.

  ```lua
  a, bg = ((a % 171) - bi[2636]), ((a - 929)) % 4096
  ```

Removing that encoding and flattening is what makes the file analyzable.

## What this tool does

| Stage | Description |
| --- | --- |
| **Parse** | A hand-written Luau lexer/parser (Luau `continue`, compound assignment `+=`, `//`, long strings, varargs, method calls, …). |
| **Constant folding** | Detects the read-only constant pool, resolves `bi[...]` and all pure arithmetic/comparison/concatenation. State values such as `((a % 171) - bi[2636])` become plain integers. |
| **State-machine recovery** | Finds dispatch loops, recovers the basic blocks and their transitions by symbolic execution of the encoded state variables (handling the `pc`/`salt` pair), and builds a control-flow graph. |
| **Structuring** | Reconstructs `if`/`elseif`/`else` and straight-line code from acyclic machines (tree structuring with block duplication). Cyclic machines are kept as loops but their dispatch tree is flattened into a linear `if pc == N` ladder. |
| **Cleanup** | Drops dead state-variable initialisation and the flattened dispatch scaffolding. |
| **Emit** | A precedence-aware pretty printer that re-parses to an identical AST. |
| **Full recovery** *(optional)* | `--full` runs a dynamic backend: it records the VM at run time and lifts the trace back to the original Luau source. Requires Wine and a one-time setup. |

The static transformation is **semantics-preserving**. It is validated by
running the original and the deobfuscated chunk in the official Luau
interpreter and comparing observable behaviour — see [Validation](#validation).

## Usage

### CLI

```bash
# deobfuscate a file
node bin/deobfuscate.js input.luau output.luau

# write to stdout, print statistics
node bin/deobfuscate.js input.luau --stdout --stats

# only decode constants / fold arithmetic (skip control-flow work)
node bin/deobfuscate.js input.luau --fold-only

# cap the number of basic blocks emitted per unflattened machine
node bin/deobfuscate.js input.luau --budget 50000

# recover the original source (dynamic backend; see below)
node scripts/setup-full.js --accept-semantic-lifter-license
node bin/deobfuscate.js input.luau output.luau --full
```

Options:

```
-o, --output <file>   output file (default: <input>.deob.luau)
    --fold-only       only constant-fold, do not unflatten control flow
    --budget <n>      max blocks emitted per unflattened machine (default 20000)
    --stats           print transformation statistics to stderr
    --full            recover original source with the dynamic backend
    --wine-prefix <d> WINEPREFIX used by the full backend
    --stdout          write result to stdout instead of a file
-h, --help            show help
```

### Library

```js
const { deobfuscate } = require("ironbrew1-deobfuscator");

const { code, stats } = deobfuscate(source, { foldOnly: false, budget: 20000 });
console.log(stats); // { unflattened, fallback, flattened }
```

Full source recovery (dynamic backend, see below):

```js
const { deobfuscateFull } = require("ironbrew1-deobfuscator");

const { source: recovered } = deobfuscateFull("in.luau", "out.luau");
```

## Example

`test/fixtures/acyclic.luau` is a minimal flattened machine:

```lua
return (function(a, bg)
  local x
  a, bg = 0, 0
  while true do
    if a == 99 then break end
    if a == 0 then
      x = 1
      a, bg = 1, 0
      continue
    elseif a == 1 then
      if x == 1 then
        x = x + 10
        a, bg = 2, 0
        continue
      else
        a, bg = 99, 0
        continue
      end
    elseif a == 2 then
      x = x + 100
      a, bg = 99, 0
      continue
    end
  end
  return x
end)(0, 0)
```

becomes

```lua
return (function(a, bg)
        local x
        x = 1
        if x == 1 then
                x = x + 10
                x = x + 100
        end
        return x
end)(0, 0)
```

## Validation

The repository ships a semantic-equivalence harness. It wraps the original and
the deobfuscated chunk identically, calls the returned value with several
inputs under the [official Luau interpreter](https://github.com/luau-lang/luau),
and requires byte-for-byte identical output (error locations normalised).

```bash
# fetch the sample corpus (optional; ~7 MB)
node scripts/fetch-samples.js

# run unit tests
npm test

# run unit tests + Luau semantic validation
LUAU_BIN=/path/to/luau npm test
# or just the validation:
LUAU_BIN=/path/to/luau node test/validate.js

# smoke-test the dynamic backend (skipped when it is not installed)
npm run test:full
```

Current result on the 14 IronBrew1 samples in `samples/`:

```
14 passed, 0 failed, 0 skipped
```

## Full source recovery (optional)

`--full` adds a dynamic backend that recovers the **original program**, not just
a readable VM. It records the IronBrew1 interpreter while it runs (each dispatch,
its operands, and the resulting register/stack effects), lifts the trace to an
intermediate representation, and emits structured Luau.

```bash
# one-time: fetch the backend into vendor/ib1 (git-ignored)
node scripts/setup-full.js --accept-semantic-lifter-license

# recover source
node bin/deobfuscate.js samples/blocks_1.luau blocks.luau --full
```

`samples/blocks_1.luau` recovers to:

```lua
local n = 0

for i = 1, 4 do
	n += i
end

repeat
	n += 1
until n >= 13

return function(n2)
	return n + n2
end
```

All 14 samples in `samples/` recover successfully; the output matches the
reference implementation's published outputs (modulo local-variable names).

### Backend requirements and licensing

The backend is **not** vendored or redistributed by this repository. Setup
downloads it into the git-ignored `vendor/ib1` directory:

* `custom-luau.exe` and the recorder/lifter JS — MIT, from
  [ezmkmey/ironbrew1-deobfuscator](https://github.com/ezmkmey/ironbrew1-deobfuscator).
* `semantic-lifter.exe` — [luawl/semantic-lifter](https://github.com/luawl/semantic-lifter),
  **PolyForm Strict 1.0.0** (noncommercial use only). Setup requires the
  explicit `--accept-semantic-lifter-license` flag before downloading it.

The backend runs as Windows binaries under Wine (`wine64`). It is opaque,
third-party software; review it before running it. `--full` is dynamic: it
executes the sample, so only use it on inputs you are willing to run.

## Scope and limitations

The **static** mode (the default) does not emulate the VM:

* ✅ decodes the constant pool and all encoded state arithmetic;
* ✅ removes control-flow flattening wherever the recovered CFG is acyclic;
* ✅ flattens the binary-search dispatch of cyclic machines;
* ✅ is verified to preserve program semantics;
* ❌ does not reconstruct the original high-level Lua from the bytecode.

Use `--full` when you need the original source; use the static mode when you
need a dependency-free, auditable, semantics-preserving transformation that
does not execute the input.

## Project layout

```
bin/deobfuscate.js     CLI
src/lexer.js           Luau tokenizer
src/parser.js          Luau parser -> AST
src/emit.js            AST -> Luau pretty printer
src/fold.js            constant folding / algebraic simplification
src/unflatten.js       state-machine detection, CFG recovery, structuring
src/full.js            optional dynamic-backend driver (--full)
src/index.js           public API
test/run.js            unit tests
test/validate.js       Luau semantic-equivalence harness
test/full.js           dynamic-backend smoke test
test/fixtures/         small self-contained flattened machines
scripts/fetch-samples.js  download the sample corpus
scripts/setup-full.js  fetch/install the backend into vendor/ (Wine)
vendor/ib1/            downloaded backend (git-ignored)
```

## Credits and references

* [luau-lang/luau](https://github.com/luau-lang/luau) — used to validate semantics.
* [ezmkmey/ironbrew1-deobfuscator](https://github.com/ezmkmey/ironbrew1-deobfuscator) —
  the sample corpus and the recorder/lifter used by the optional `--full` backend (MIT).
* [luawl/semantic-lifter](https://github.com/luawl/semantic-lifter) — the optional
  IR-lifting backend (PolyForm Strict 1.0.0; downloaded on demand, not redistributed).
* The IronBrew project for the original obfuscator.

## License

MIT
