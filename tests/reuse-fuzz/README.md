# reuse-fuzz: random programs for the call reuse pass

A seeded generator that writes programs with loops of equal calls, builds them with the pass off and on, and compares each seed with Node,
byte by byte. A lab tool: it lives on `lab/reuse-fuzz`, whose `.github/workflows/bench.yml` replaces the bench workflow with this run.
The pass it attacks (slice callreuse) was closed on 2026-12-29 because a lookup costs more than it saves on the REST app.

## Files

| file | what |
|---|---|
| `gen.mjs` | seeds below 10000: loop exits, nesting, recursion, generator and await, the eval engine, getters, Proxy, plus a JS stand-in of the rule and its mutants |
| `shapes.mjs` | seeds from 10000: one shape per `seed % 14`, and `GATE`, the minimum coverage |
| `run.mjs` | builds in batches, runs one seed per process, prints differences, the coverage table and the gate |

## Running

    gh workflow run bench.yml -R <repo> --ref lab/reuse-fuzz -f 'targets=["<sha>"]' -f count=250 -f from=10000 \
      -f 'shards=[0]' -f base_env=SCRIPTC_CALLREUSE=0 -f pass_env=SCRIPTC_CALLREUSE_STATS=1 -f report_env=SCRIPTC_CALLREUSE=report

`node run.mjs --standin --from 0 --count 1000` checks, with Node only, that the old set catches the mutants of the stand-in.

Exit code 1: a seed prints something else only with the pass on. Exit code 3: no such seed, but the gate is red. A red gate means the run
says nothing about the rules it lists. A seed that differs from Node with the pass off never fails the job: read `MAIN DIFFERS`.

## Coverage of the new shapes

MEASURED in zivyn:52602382890 (generator 5482beaba0, one shard of 250 seeds, C and LLVM, compiler 48acdeefa7 and three of its mutants).

Covered, with real hits or, where nothing may be stored, with lookups:

- primitives read from a table by constructor tests; BigInt.asUintN and asIntN; bytes values between equal primitive calls;
- a function value returned by another call; strings equal up to a NUL (mutant red in 18 seeds);
- a stored result holding a closure with state, called indirectly (mutant red in 10 seeds);
- an impure module arrow called directly.

NOT covered:

- class instances in any form (`inst`, `optfield`, `rows`: 0 of 63 seeds ran). So nothing about property tables, removed fields or the
  remembered member row. 41 seeds build and then throw `a property write on a dynamic <class> is not supported yet` with the pass off (a
  compiler refusal at run time; INFERRED: the write that adds a key through an `any` parameter). The other 22 did not build: `Object.freeze`
  of an aliased value, the static member `prototype` of a class, and a missing helper of this generator (fixed after the run);
- the door before an unmarked function called by value: the mutant that removes it stayed green (`byval:table`, `byval:param`: no hit);
- a module Buffer read by the callee, and `Buffer.from` over a source changed between calls (no hit);
- `progfn` and `anew` (program-long functions, functions made anew): added after the run, only ever run in Node.

To cover instances the writes have to go another way, for example keys added in the constructor under a computed name, as the pass's own
corpus row 28371 does.

The old set (seeds below 10000) was last run whole with no coverage gate: several of its shapes (continue, throw, generator, await) had no
hit, so it says nothing about them.
