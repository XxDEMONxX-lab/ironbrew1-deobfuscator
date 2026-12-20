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

The transformation is **semantics-preserving**. It is validated by running the
original and the deobfuscated chunk in the official Luau interpreter and
comparing observable behaviour — see [Validation](#validation).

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
```

Options:

```
-o, --output <file>   output file (default: <input>.deob.luau)
    --fold-only       only constant-fold, do not unflatten control flow
    --budget <n>      max blocks emitted per unflattened machine (default 20000)
    --stats           print transformation statistics to stderr
    --stdout          write result to stdout instead of a file
-h, --help            show help
```

### Library

```js
const { deobfuscate } = require("ironbrew1-deobfuscator");

const { code, stats } = deobfuscate(source, { foldOnly: false, budget: 20000 });
console.log(stats); // { unflattened, fallback, flattened }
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
```

Current result on the 14 IronBrew1 samples in `samples/`:

```
14 passed, 0 failed, 0 skipped
```

## Scope and limitations

IronBrew1 is a **virtual-machine obfuscator**. The user program is compiled to
encoded bytecode and executed by the VM interpreter that lives inside the
flattened code. This tool performs *static* deobfuscation:

* ✅ decodes the constant pool and all encoded state arithmetic;
* ✅ removes control-flow flattening wherever the recovered CFG is acyclic;
* ✅ flattens the binary-search dispatch of cyclic machines;
* ✅ is verified to preserve program semantics;
* ❌ does **not** emulate the VM, so it does not reconstruct the original
  high-level Lua program from the embedded bytecode.

Full source recovery (mapping the bytecode back to the author's original code)
requires dynamic VM emulation plus a lifter, which is a much larger project
(see the reference implementation linked below). This tool is the static
front-end: it turns an opaque, constant-encoded state machine into readable,
structured, equivalent Luau that is far easier to analyse and instrument.

## Project layout

```
bin/deobfuscate.js     CLI
src/lexer.js           Luau tokenizer
src/parser.js          Luau parser -> AST
src/emit.js            AST -> Luau pretty printer
src/fold.js            constant folding / algebraic simplification
src/unflatten.js       state-machine detection, CFG recovery, structuring
src/index.js           public API
test/run.js            unit tests
test/validate.js       Luau semantic-equivalence harness
test/fixtures/         small self-contained flattened machines
scripts/fetch-samples.js  download the sample corpus
```

## Credits and references

* [luau-lang/luau](https://github.com/luau-lang/luau) — used to validate semantics.
* [ezmkmey/ironbrew1-deobfuscator](https://github.com/ezmkmey/ironbrew1-deobfuscator) —
  the sample corpus and a reference (dynamic) deobfuscator.
* The IronBrew project for the original obfuscator.

## License

MIT
