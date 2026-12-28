/* A prototype-class's methods must all reach their call sites.
 *
 * WHY THIS FILE EXISTS, AND WHY IT IS DATED BEFORE THE ARM THAT NEEDS IT:
 * `lower-modules.ts` derives a class def's method list by REACHABILITY —
 * `def.methods.filter((m) => reachable.has("%" + def.name + "." + m))` —
 * and that filter IS the dead-stripper (tests/harness/deadstrip.test.ts
 * pins that an unreached body leaves no trace in the emitted C, so
 * bypassing the filter is not available; it would emit unused method
 * bodies, a size cost in a size project). The consequence for a class the
 * frontend SYNTHESIZES from a JavaScript pre-class constructor
 * (`function K(){...}` + `K.prototype.m = function(){...}`) is that a
 * method whose call site never fires `noteEdge` is dropped SILENTLY at
 * lowering and then fails validation at the call as a phantom undeclared
 * function. The validator now names reachability as the cause
 * (packages/compiler/src/ir/validate.test.ts) — this file is the other
 * half: the end-to-end evidence that each REACH SHAPE actually notes its
 * edge, one row per shape, so a regression names WHICH shape broke rather
 * than only that something did.
 *
 * SCORED AGAINST A LIVE NODE, NOT A TRANSCRIBED STRING. Every program
 * here is plain JavaScript that Node runs unchanged, so the oracle is
 * `process.execPath` executing the very file that was compiled. A
 * hard-coded expectation can rot into agreement with a wrong compiler;
 * a live oracle cannot.
 *
 * BOTH LANES. The LLVM backend keeps its own emitter and this project has
 * shipped a fix green on one lane and wrong on the other.
 *
 * TODAY (before the prototype-class arm lands) every one of these
 * compiles through the per-use dyn box in lower-classes.ts and answers
 * correctly — that is the point of a "can only turn a refusal or a dyn
 * box into a class" arm: this file must be green BEFORE and AFTER, and
 * the change it is guarding against is the one that makes it red.
 */
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";

const LANES = ["c", "llvm"] as const;
type Lane = (typeof LANES)[number];

/** One reach shape per row. The NAME is the shape, because a failure has
 * to say which one stopped noting its edge. */
const PROGRAMS: readonly { name: string; src: string }[] = [
  {
    // The plain shape: `new K(a)` into a local, then `inst.m()`.
    name: "a method called directly on a new-produced instance",
    src:
      "function Box(v) { this.v = v }\n" +
      "Box.prototype.get = function () { return this.v }\n" +
      "var b = new Box(7)\n" +
      "console.log(String(b.get()))\n",
  },
  {
    // The instance is never bound to a name at all.
    name: "a method called on a construction expression directly",
    src:
      "function Box(v) { this.v = v }\n" +
      "Box.prototype.get = function () { return this.v }\n" +
      "console.log(String(new Box(9).get()))\n",
  },
  {
    // TRANSITIVE REACH. `inner` is named by no user statement — its only
    // caller is another synthesized method. If `noteEdge` fires while
    // lowering user code but not while lowering a synthesized body, this
    // is the row that goes red.
    name: "a method reached ONLY from another prototype method",
    src:
      "function Box(v) { this.v = v }\n" +
      "Box.prototype.inner = function () { return this.v * 2 }\n" +
      "Box.prototype.outer = function () { return this.inner() + 1 }\n" +
      "var b = new Box(5)\n" +
      "console.log(String(b.outer()))\n",
  },
  {
    // Reached only from the CONSTRUCTOR body, which lowers on its own
    // entry point (`%K.constructor`) and can note edges independently of
    // the method entry point.
    name: "a method reached ONLY from the constructor",
    src:
      "function Box(v) { this.v = v; this.d = this.twice(v) }\n" +
      "Box.prototype.twice = function (n) { return n + n }\n" +
      "var b = new Box(6)\n" +
      "console.log(String(b.d))\n",
  },
  {
    // Two hops, both invisible to user code: ctor -> a -> b.
    name: "a method reached only through the constructor and one more hop",
    src:
      "function Box(v) { this.v = v; this.d = this.a(v) }\n" +
      "Box.prototype.a = function (n) { return this.b(n) + 1 }\n" +
      "Box.prototype.b = function (n) { return n * 10 }\n" +
      "var b = new Box(3)\n" +
      "console.log(String(b.d))\n",
  },
  {
    // The receiver is a PARAMETER, so the call site does not syntactically
    // name the class at all.
    name: "a method called through a function parameter",
    src:
      "function Box(v) { this.v = v }\n" +
      "Box.prototype.get = function () { return this.v }\n" +
      "function use(x) { return x.get() }\n" +
      "console.log(String(use(new Box(4))))\n",
  },
  {
    // The receiver is an ALIAS binding, and the method is reached through
    // both names.
    name: "a method called through an alias binding",
    src:
      "function Box(v) { this.v = v }\n" +
      "Box.prototype.get = function () { return this.v }\n" +
      "var b = new Box(2)\n" +
      "var alias = b\n" +
      "console.log(String(b.get()) + ',' + String(alias.get()))\n",
  },
  {
    // The receiver comes out of an ARRAY, so its static type is whatever
    // the element type is, not the construction's.
    name: "a method called on an instance read back out of an array",
    src:
      "function Box(v) { this.v = v }\n" +
      "Box.prototype.get = function () { return this.v }\n" +
      "var xs = [new Box(1), new Box(2)]\n" +
      "console.log(String(xs[0].get()) + ',' + String(xs[1].get()))\n",
  },
  {
    // A method that MUTATES a field the constructor also sets, and returns
    // `this` for chaining — the Writer shape. `pos` in zapo's Reader takes
    // sixteen method writes against an initializer of 0, so the slot type
    // must admit the method writes and not only the initializer.
    name: "a chaining method that rewrites a constructor-initialised field",
    src:
      "function Box(v) { this.v = v }\n" +
      "Box.prototype.bump = function (n) { this.v = this.v + n; return this }\n" +
      "Box.prototype.get = function () { return this.v }\n" +
      "var b = new Box(1)\n" +
      "console.log(String(b.bump(4).bump(5).get()))\n",
  },
  {
    // THE SIBLING ALIAS (`p.prototype.int64 = p.prototype.uint64` is four
    // of these in zapo's bundle). Two prototype names, ONE body. A method
    // table that files an alias as data — or binds the wrong body to it —
    // answers wrongly rather than failing, so the two names must return
    // values that CANNOT be confused with each other.
    name: "two prototype names sharing one body, and a third with its own",
    src:
      "function Box(v) { this.v = v }\n" +
      "Box.prototype.wide = function () { return this.v + 1000 }\n" +
      "Box.prototype.narrow = function () { return this.v + 1 }\n" +
      "Box.prototype.alias = Box.prototype.wide\n" +
      "var b = new Box(5)\n" +
      "console.log(String(b.wide()) + ',' + String(b.narrow()) + ',' + String(b.alias()))\n",
  },
  {
    // TWO classes in one file whose methods share a name. A method table
    // keyed by method name rather than by (class, method) binds one of
    // these to the other's body — a wrong answer, not a build failure.
    name: "two prototype-classes with same-named methods",
    src:
      "function A(v) { this.v = v }\n" +
      "A.prototype.get = function () { return 'A' + String(this.v) }\n" +
      "function B(v) { this.v = v }\n" +
      "B.prototype.get = function () { return 'B' + String(this.v) }\n" +
      "console.log(new A(1).get() + ',' + new B(2).get())\n",
  },
  {
    // Names REUSED in different scopes. Minification puts two distinct
    // classes behind one identifier (`n`, `o` and `s` each name two
    // classes in zapo's bundle), so an IR class name minted from the
    // BINDING NAME rather than from position merges them.
    name: "two distinct prototype-classes behind one identifier in different scopes",
    src:
      "function makeOne() {\n" +
      "  function K(v) { this.v = v }\n" +
      "  K.prototype.tell = function () { return 'one:' + String(this.v) }\n" +
      "  return new K(1)\n" +
      "}\n" +
      "function makeTwo() {\n" +
      "  function K(w) { this.w = w }\n" +
      "  K.prototype.tell = function () { return 'two:' + String(this.w) }\n" +
      "  return new K(2)\n" +
      "}\n" +
      "console.log(makeOne().tell() + ',' + makeTwo().tell())\n",
  },
  {
    // The DEAD-STRIP side, stated as behaviour rather than as an emission
    // grep: an unreached method must not change what a reached one
    // answers. (What the C must not CONTAIN is deadstrip.test.ts's
    // contract; asserting it here before the arm exists would only
    // measure the dyn box's property table.)
    name: "an unreached method beside reached ones",
    src:
      "function Box(v) { this.v = v }\n" +
      "Box.prototype.get = function () { return this.v }\n" +
      "Box.prototype.neverCalledFromAnywhere = function () { return this.v - 999 }\n" +
      "var b = new Box(8)\n" +
      "console.log(String(b.get()))\n",
  },
];

let lab = "";
interface Built {
  ok: boolean;
  diags: { code: string; message: string }[];
  binaryPath?: string;
  cPath?: string;
  oracle: string;
}
const BUILT = new Map<string, Built>();

function slug(name: string): string {
  return name.replace(/[^a-z0-9]+/gi, "-").slice(0, 60);
}

async function build(name: string, src: string, backend: Lane): Promise<Built> {
  const dir = join(lab, `${slug(name)}-${backend}`);
  await mkdir(dir, { recursive: true });
  // `.js`, deliberately: the arm this file guards is JavaScript-only
  // (`isJsSourceFile`), mirroring `fnOwnPropBox` — in TypeScript the
  // checker has a declared type at the construction.
  const file = join(dir, "main.js");
  await writeFile(file, src, "utf8");
  const res = await compile(file, { outPath: join(dir, exeName("program")), outDir: dir, backend });
  return {
    ok: res.ok,
    diags: (res.diagnostics ?? []).map((d) => ({ code: d.code, message: d.message })),
    ...(res.ok ? { binaryPath: res.binaryPath, cPath: res.cPath } : {}),
    oracle: execFileSync(process.execPath, [file], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }),
  };
}

function run(bin: string): { stdout: string; status: number | null } {
  try {
    return {
      stdout: execFileSync(bin, [], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }),
      status: 0,
    };
  } catch (e) {
    const err = e as { status?: number; stdout?: string };
    return { stdout: err.stdout ?? "", status: err.status ?? null };
  }
}

beforeAll(async () => {
  lab = await mkdtemp(join(process.env["TMPDIR"] ?? process.env["TMP"] ?? ".", "scriptc-protoclass-"));
  for (const backend of LANES) {
    for (const p of PROGRAMS) BUILT.set(`${p.name}:${backend}`, await build(p.name, p.src, backend));
  }
}, 1_800_000);

describe("a JavaScript pre-class constructor's prototype methods", () => {
  // THE SELF-TEST. A harness that cannot report "the oracle disagreed"
  // cannot be trusted when it reports agreement. Every oracle string must
  // be non-empty and they must not all be the same string — if the node
  // runs silently produced nothing, or produced one constant, every
  // comparison below would pass vacuously.
  test("the oracle is live: every program printed, and they differ", () => {
    const seen = new Set<string>();
    for (const p of PROGRAMS) {
      const b = BUILT.get(`${p.name}:c`)!;
      expect(b.oracle, `node printed nothing for: ${p.name}`).not.toBe("");
      seen.add(b.oracle);
    }
    expect(seen.size, "every program produced the same oracle string — the oracle is not live").toBeGreaterThan(
      PROGRAMS.length / 2,
    );
  });

  test.for(PROGRAMS.map((p) => [p.name, p] as const))(
    "every method reaches its call site: %s",
    ([, p]) => {
      for (const backend of LANES) {
        const b = BUILT.get(`${p.name}:${backend}`)!;
        expect(
          b.ok,
          `${p.name} (${backend}) did not compile. A [call to undeclared function "%K.m"] here ` +
            `means a synthesized method was pruned because its call site never fired noteEdge: ` +
            b.diags.map((d) => `${d.code} ${d.message.slice(0, 200)}`).join(" | "),
        ).toBe(true);
        const r = run(b.binaryPath!);
        expect(r.status, `${p.name} (${backend}) exit code`).toBe(0);
        expect(
          r.stdout,
          `${p.name} (${backend}) must print exactly what ${process.execPath} prints`,
        ).toBe(b.oracle);
      }
    },
  );
});

/* ── SCRIPTC_PROTOCLASS=1: the arm's OTHER state ─────────────────────────
 *
 * The arm is OFF by default and everything above scores the default. This
 * block scores the arm ON, and it is deliberately a MIXED ledger: some shapes
 * answer Node-exactly through the synthesized class, and some do not — those
 * are NAMED GAPS, pinned so the day one is fixed this file says so out loud
 * instead of quietly agreeing.
 *
 * THE GAP THIS FILE ORIGINALLY PINNED IS CLOSED, and the closing is what
 * moved four rows. It was: A CLASS INSTANCE COERCED INTO A DYN SLOT KEEPS ITS
 * FIELDS AND LOSES ITS METHODS —
 *
 *     class Box { constructor(v) { this.v = v } get() { return this.v } }
 *     function use(x) { return x.get() }
 *     console.log(String(use(new Box(7))))
 *
 *     node    -> 7
 *     scriptc -> Uncaught TypeError: x.get is not a function
 *
 * — and the boxing descriptor's member table answers it now, so both slots
 * that reach a dyn-typed destination in a JavaScript file (an untyped
 * PARAMETER, and a `var` binding whose slot is decided when the declaration
 * HOISTS, before any initializer has lowered) DISPATCH. Those two rows moved
 * up into the answering set, by measurement, when this file went red saying
 * so.
 *
 * WHAT STILL STOPS THE ARM DEFAULTING ON is a different mechanism, and the
 * rows below name it: A CLASS INSTANCE HAS A FIXED LAYOUT, AND A JAVASCRIPT
 * OBJECT DOES NOT. The per-use dyn box the arm replaces is a real dyn object,
 * so a program may add an own property to it and delete one; a class instance
 * has struct slots and no representation for either. Both refuse LOUDLY (a
 * throw at the site, not a fabricated shape), and both are MATCH → WRONG for
 * a program that does it — which is why the flag stays.
 *
 * The rest of the object surface is NOT in that list any more and is not
 * pinned here for that reason: `{...inst}`, `Object.assign`, `Object.keys`,
 * `Object.values`, `Object.entries`, `JSON.stringify`, `Object.hasOwn`,
 * `'k' in inst`, `util.inspect` and `console.log` all answer Node-exactly off
 * the same member table (tests/harness/dyn-class-object-surface.test.ts is
 * their guard, both arm states, both lanes).
 */
const ARM = "SCRIPTC_PROTOCLASS";
const PROTO = "function Box(v) { this.v = v }\nBox.prototype.get = function () { return this.v }\n";

const ARMED: readonly { name: string; src: string; gap: string | null }[] = [
  {
    name: "a const binding holding the instance",
    src: PROTO + "function run() { const b = new Box(7); return b.get() }\nconsole.log(String(run()))\n",
    gap: null,
  },
  {
    name: "a let binding the file never reassigns",
    src: PROTO + "function run() { let b = new Box(7); return b.get() }\nconsole.log(String(run()))\n",
    gap: null,
  },
  {
    // WAS a named gap: a `var` slot is typed when the declaration HOISTS,
    // before the initializer lowers, so the instance boxes into a dyn slot.
    // It still does — and the box now DISPATCHES, off the member table. This
    // is the shape that matters most, because minified bundles spell `var`.
    name: "a var binding holding the instance",
    src: PROTO + "function run() { var b = new Box(7); return b.get() }\nconsole.log(String(run()))\n",
    gap: null,
  },
  {
    // WAS a named gap, and was never this arm's doing: identical for a
    // declared `class`. The member table answers it for both spellings.
    name: "the instance through an untyped parameter",
    src: PROTO + "function use(x) { return x.get() }\nconsole.log(String(use(new Box(4))))\n",
    gap: null,
  },
  {
    // WAS a named gap (`delete inst.v` removes an own property in JS, and a
    // class instance's fields are struct slots). A deleted field is now a dyn
    // slot holding the absent marker, so the own-key surfaces answer Node's
    // list byte for byte.
    name: "a field deleted off the instance",
    src:
      PROTO +
      "function run() { var b = new Box(7); delete b.v; return JSON.stringify(Object.keys(b)) }\n" +
      "console.log(run())\n",
    gap: null,
  },
  {
    name: "a constructor that is also called without new",
    src:
      "function P(a) { if (!(this instanceof P)) return new P(a); this.a = a }\n" +
      "P.prototype.get = function () { return this.a }\n" +
      "console.log(String(P(1).get()) + String(new P(2).get()))\n",
    gap: null,
  },
  {
    name: "a constructor applied to another object with call",
    src: PROTO + "const bag = {}\nBox.call(bag, 9)\nconsole.log(String(bag.v) + String(new Box(4).get()))\n",
    gap: null,
  },
  {
    // NAMED GAP, the same fact from the other side: JS lets a program ADD an
    // own property to any object, and a struct has no slot to add.
    name: "an expando written onto the instance",
    src:
      PROTO +
      "function run() { var b = new Box(7); b.z = 3; return JSON.stringify(Object.keys(b)) }\n" +
      "console.log(run())\n",
    gap: "a class instance has a fixed layout and no slot for a property the class does not declare",
  },
];

describe("SCRIPTC_PROTOCLASS=1 — the arm ON", () => {
  const RESULT = new Map<string, { ok: boolean; matched: boolean; detail: string }>();
  beforeAll(async () => {
    const prev = process.env[ARM];
    process.env[ARM] = "1";
    try {
      for (const p of ARMED) {
        const b = await build("armed-" + p.name, p.src, "c");
        const r = b.ok ? run(b.binaryPath!) : { stdout: "", status: null };
        RESULT.set(p.name, {
          ok: b.ok,
          matched: b.ok && r.status === 0 && r.stdout === b.oracle,
          detail: b.ok
            ? `exit ${String(r.status)} stdout ${JSON.stringify(r.stdout)} oracle ${JSON.stringify(b.oracle)}`
            : b.diags.map((d) => `${d.code} ${d.message.slice(0, 160)}`).join(" | "),
        });
      }
    } finally {
      if (prev === undefined) delete process.env[ARM];
      else process.env[ARM] = prev;
    }
  }, 1_800_000);

  test.for(ARMED.filter((p) => p.gap === null).map((p) => [p.name, p] as const))(
    "answers Node-exactly with the arm ON: %s",
    ([, p]) => {
      const r = RESULT.get(p.name)!;
      expect(r.matched, `${p.name}: ${r.detail}`).toBe(true);
    },
  );

  test.for(ARMED.filter((p) => p.gap !== null).map((p) => [p.name, p] as const))(
    "NAMED GAP, still open: %s",
    ([, p]) => {
      const r = RESULT.get(p.name)!;
      // Pinned as a divergence ON PURPOSE. If this goes green the gap closed —
      // move the row up, and reconsider whether the arm can default ON.
      expect(
        r.matched,
        `${p.name} now MATCHES with the arm on — the gap (${p.gap!}) is CLOSED. ` +
          `Move this row into the answering set and re-examine the default. ${r.detail}`,
      ).toBe(false);
    },
  );
});

/* ── the arm ON, constructors inside a wrapper ───────────────────────────
 *
 * Class bodies are module-level functions, so a wrapper's `var`s and functions they read live in module storage when the wrapper runs at most
 * once (lower-wrapper-lift.ts). Every other wrapper keeps the path it has without the arm. Both answer as Node does.
 */
const BOX = "function Box(v) { this.v = v }\n";
const HELPER =
  "var o = Object.getOwnPropertyNames, r = (e, t) => function () { return t || (0, e[o(e)[0]])((t = { exports: {} }).exports, t), t.exports }\n";

/** The memoising body of esbuild's `__commonJS`, under any name. */
const helperNamed = (name: string): string => HELPER.replace(" r = ", ` ${name} = `);
/** A wrapped module whose class reads a local of its run, keeping the first run's maker. */
const counted = (call: string, tail: string): string =>
  "var runs = 0, first\nvar load = " + call + "({ 'x.js'(e, t) {\n  var k = 'k' + (++runs)\n  " + BOX +
  "  Box.prototype.get = function () { return k + this.v }\n  t.exports.make = function (v) { return new Box(v).get() }\n" +
  "  if (!first) first = t.exports.make\n" + tail + "} })\n";

/** `lifted`: whether the wrapper's locals move to module storage, read off the generated C. */
const WRAPPED: readonly { name: string; src: string; lifted?: boolean }[] = [
  {
    name: "an IIFE whose method reads its var and its function",
    lifted: true,
    src:
      "(function () {\n  var n = 10\n  function add(x) { return x + n }\n  " + BOX +
      "  Box.prototype.get = function () { return add(this.v) }\n  console.log(String(new Box(1).get()))\n})()\n",
  },
  {
    name: "a local reassigned after the class is made",
    lifted: true,
    src:
      "(function () {\n  var tag = 'a'\n  " + BOX + "  Box.prototype.get = function () { return tag + this.v }\n" +
      "  Box.prototype.set = function (t) { tag = t }\n  var b = new Box(1)\n  console.log(b.get())\n  tag = 'b'\n  console.log(b.get())\n" +
      "  b.set('c')\n  console.log(b.get() + tag)\n})()\n",
  },
  {
    name: "a method called before the local is set",
    lifted: true,
    src:
      "(function () {\n  " + BOX + "  Box.prototype.get = function () { return String(later) }\n  var b = new Box(1)\n  console.log(b.get())\n" +
      "  var later = 'set'\n  console.log(b.get())\n})()\n",
  },
  {
    name: "a function declared below the statement that reaches it",
    lifted: true,
    src:
      "(function () {\n  " + BOX + "  Box.prototype.get = function () { return late(this.v) }\n  console.log(new Box('x').get())\n" +
      "  function late(s) { return 'hoisted ' + s }\n})()\n",
  },
  {
    name: "a wrapper that runs twice keeps one set of locals per run",
    lifted: false,
    src:
      "function make(n) {\n  var seen = n * 10\n  " + BOX + "  Box.prototype.get = function () { return seen + this.v }\n  return new Box(n)\n}\n" +
      "var first = make(1)\nvar second = make(2)\nconsole.log(String(first.get()) + ',' + String(second.get()))\n",
  },
  {
    name: "a body reading the wrapper's parameter",
    lifted: false,
    src:
      "(function (step) {\n  " + BOX + "  Box.prototype.get = function () { return this.v + step }\n  console.log(String(new Box(1).get()))\n})(5)\n",
  },
  {
    name: "a function of the wrapper used as a constructor by a method",
    lifted: true,
    src:
      "(function () {\n  function Op(n) { this.n = n }\n  var step = 1\n  " + BOX +
      "  Box.prototype.get = function () { var op = new Op(this.v + step); return op.n }\n  console.log(String(new Box(1).get()))\n})()\n",
  },
  {
    name: "locals made from the wrapper's arguments and this",
    lifted: true,
    src:
      "(function () {\n  'use strict'\n  var count = arguments.length\n  var self = typeof this\n  " + BOX +
      "  Box.prototype.get = function () { return count + ' ' + self + ' ' + this.v }\n  console.log(new Box(1).get())\n})(1, 2, 3)\n",
  },
  {
    name: "a wrapper that throws half way",
    lifted: true,
    src:
      "var keep\ntry {\n  (function () {\n    var early = 'before'\n    " + BOX +
      "    Box.prototype.get = function () { return early + ' ' + String(late) }\n    keep = new Box(1)\n    throw new Error('boom')\n" +
      "    var late = 'after'\n  })()\n} catch (e) { console.log(e.message) }\nconsole.log(keep.get())\n",
  },
  {
    name: "a module wrapper of the commonjs helper, asked for twice",
    lifted: true,
    src:
      HELPER +
      "var load = r({ 'box.js'(e, t) {\n  var runs = 0\n  runs++\n  var prefix = 'p' + runs\n  " + BOX +
      "  Box.prototype.get = function () { return prefix + this.v }\n  t.exports = function (v) { return new Box(v).get() }\n} })\n" +
      "var a = load()\nvar b = load()\nconsole.log(a(1) + ',' + b(2) + ',' + String(a === b))\n",
  },
  {
    name: "two methods sharing a counter of the wrapper",
    lifted: true,
    src:
      "(function () {\n  var made = 0, last\n  function Box(v) { this.v = v; made++; last = v }\n" +
      "  Box.prototype.stats = function () { return made + ':' + last + ':' + this.v }\n  var a = new Box(3)\n  var b = new Box(4)\n" +
      "  console.log(a.stats() + ' ' + b.stats())\n})()\n",
  },
  {
    name: "the helper's body under the helper's usual name",
    lifted: true,
    src: helperNamed("__commonJS") + counted("__commonJS", "") + "var x = load()\nconsole.log(x.make(1) + load().make(2) + runs)\n",
  },
  {
    name: "a function called __commonJS that runs its argument on every call",
    lifted: false,
    src:
      "function __commonJS(e) {\n  return function () { var t = { exports: {} }; e[Object.keys(e)[0]](t.exports, t); return t.exports }\n}\n" +
      counted("__commonJS", "") + "var a = load()\nvar b = load()\nconsole.log(a.make(1) + ' ' + b.make(2) + ' ' + first(3) + ' ' + runs)\n",
  },
  {
    name: "a wrapper that throws and is asked for again, the cache set before the call",
    lifted: true,
    src:
      helperNamed("r") + counted("r", "  throw new Error('first')\n") +
      "try { load() } catch (err) { console.log(err.message) }\nconsole.log(load().make(1) + ' ' + first(2) + ' ' + runs)\n",
  },
  {
    name: "a helper that empties its cache when the wrapper throws",
    lifted: false,
    src:
      "var o = Object.getOwnPropertyNames, r = (e, t) => function () { try { return t || (0, e[o(e)[0]])((t = { exports: {} }).exports, t), t.exports } " +
      "catch (err) { throw t = 0, err } }\n" +
      counted("r", "  if (runs === 1) throw new Error('first')\n") +
      "try { load() } catch (err) { console.log(err.message) }\nconsole.log(load().make(1) + ' ' + first(2) + ' ' + runs)\n",
  },
  {
    name: "a wrapper reached again through a circular require",
    lifted: true,
    src:
      helperNamed("r") +
      "var loadA = r({ 'a.js'(e, t) {\n  var name = 'a'\n  " + BOX + "  Box.prototype.get = function () { return name + this.v }\n" +
      "  t.exports.make = function (v) { return new Box(v).get() }\n  var other = loadB()\n  name = 'late'\n  t.exports.seen = other.seen\n} }), " +
      "loadB = r({ 'b.js'(e, t) { t.exports.seen = loadA().make(1) } })\n" +
      "console.log(loadA().seen + ' ' + loadA().make(2))\n",
  },
  {
    name: "a static called from the constructor, a method and another static",
    lifted: true,
    src:
      "(function () {\n  function Box(v) { this.v = Box.twice(v) }\n  Box.twice = function (v) { return v * 2 }\n" +
      "  Box.from = function (v) { return new Box(Box.twice(v)) }\n  Box.prototype.get = function () { return Box.twice(this.v) }\n" +
      "  var b = Box.from(1)\n  console.log(b.get() + ' ' + new Box(3).get() + ' ' + Box.from(5).v + ' ' + String(b instanceof Box))\n})()\n",
  },
  {
    name: "a static reached through the module's export name",
    lifted: true,
    src:
      helperNamed("r") +
      "var load = r({ 'box.js'(e, t) {\n  t.exports = Box\n  " + BOX + "  Box.alloc = function (n) { return 'a' + n }\n" +
      "  Box.prototype.take = function () { return Box.alloc(this.v) }\n} }), use = r({ 'use.js'(e, t) {\n  var B = load()\n" +
      "  function W(v) { this.v = v }\n  W.prototype.run = function () { return new B(this.v).take() + B.alloc(9) }\n  t.exports = W\n} })\n" +
      "var W = use()\nconsole.log(new W(1).run())\n",
  },
  {
    name: "a static reassigned inside a method, after callers ran",
    lifted: true,
    src:
      "(function () {\n  " + BOX + "  var first = function () { return 'one' }\n  Box.create = first\n" +
      "  Box.make = function () { return Box.create() }\n  Box.prototype.get = function () { return Box.create() + this.v }\n" +
      "  Box.prototype.configure = function (tag) { Box.create = function () { return tag } }\n  var b = new Box(1)\n" +
      "  console.log(b.get() + ' ' + Box.make())\n  b.configure('two')\n  console.log(b.get() + ' ' + Box.make())\n" +
      "  Box.create = first\n  console.log(b.get() + ' ' + Box.make())\n})()\n",
  },
  {
    name: "a static read before it is assigned",
    lifted: true,
    src:
      "(function () {\n  " + BOX + "  Box.prototype.get = function () { try { return Box.later(this.v) } catch (e) { return String(e instanceof TypeError) } }\n" +
      "  Box.prototype.kind = function () { return typeof Box.later }\n  var b = new Box(1)\n  console.log(b.get() + ' ' + b.kind())\n" +
      "  Box.later = function (v) { return 'now ' + v }\n  console.log(b.get() + ' ' + b.kind())\n})()\n",
  },
  {
    name: "a static and a prototype method under one name",
    lifted: true,
    src:
      "(function () {\n  " + BOX + "  Box.get = function () { return 'static' }\n" +
      "  Box.prototype.get = function () { return 'own ' + this.v + ' ' + Box.get() }\n  console.log(new Box(1).get() + ' ' + Box.get())\n})()\n",
  },
  {
    name: "statics copied and inherited by a second constructor",
    lifted: true,
    src:
      "(function () {\n  " + BOX + "  Box.hello = function () { return 'hello' }\n  function Sub(v) { Box.call(this, v) }\n" +
      "  (Sub.prototype = Object.create(Box.prototype)).constructor = Sub\n  Object.setPrototypeOf(Sub, Box)\n" +
      "  Sub.prototype.get = function () { return Sub.hello() + this.v }\n  console.log(new Sub(2).get())\n" +
      "  Box.hello = function () { return 'bye' }\n  console.log(new Sub(3).get())\n})()\n",
  },
  {
    name: "a static that holds a value",
    lifted: true,
    src:
      "(function () {\n  " + BOX + "  Box.count = 0\n  Box.zero = new Box(0)\n  Box.zero.shown = function () { return 'z' }\n" +
      "  Box.prototype.next = function () { Box.count++; return Box.count + ':' + Box.zero.v + Box.zero.shown() }\n" +
      "  var b = new Box(1)\n  console.log(b.next() + ' ' + b.next() + ' ' + String(Box.zero instanceof Box))\n})()\n",
  },
  {
    name: "a method called on the instance a static value holds",
    lifted: true,
    src:
      "(function () {\n  " + BOX + "  Box.prototype.get = function () { return this.v }\n  Box.zero = new Box(7)\n" +
      "  Box.of = function (v) { return v === 0 ? Box.zero : new Box(v) }\n  console.log(String(Box.zero.get() + Box.of(0).get() + Box.of(2).get()))\n})()\n",
  },
  {
    name: "this inside a static",
    lifted: true,
    src:
      "(function () {\n  " + BOX + "  Box.tag = 't'\n  Box.who = function () { return this.tag }\n" +
      "  Box.prototype.get = function () { return Box.who() + this.v }\n  console.log(new Box(1).get() + ' ' + Box.who.call({ tag: 'other' }))\n})()\n",
  },
  {
    name: "delete and keys on the constructor",
    lifted: true,
    src:
      "(function () {\n  " + BOX + "  Box.a = function () { return 'a' }\n  Box.b = 2\n" +
      "  Box.prototype.drop = function () { delete Box.a; return Object.keys(Box).join(',') }\n  var x = new Box(1)\n" +
      "  console.log(Object.keys(Box).join(','))\n  console.log(x.drop() + ' ' + typeof Box.a + ' ' + String('a' in Box))\n})()\n",
  },
];

describe("SCRIPTC_PROTOCLASS=1 — constructors inside a wrapper", () => {
  const RESULT = new Map<string, { matched: boolean; detail: string }>();
  const LIFTED = new Map<string, boolean>();
  beforeAll(async () => {
    const prev = process.env[ARM];
    process.env[ARM] = "1";
    try {
      for (const p of WRAPPED) {
        for (const backend of LANES) {
          const b = await build("wrapped-" + p.name, p.src, backend);
          if (backend === "c" && b.cPath !== undefined) LIFTED.set(p.name, /wl\d+/.test(await readFile(b.cPath, "utf8")));
          const r = b.ok ? run(b.binaryPath!) : { stdout: "", status: null };
          RESULT.set(`${p.name}:${backend}`, {
            matched: b.ok && r.status === 0 && r.stdout === b.oracle,
            detail: b.ok
              ? `exit ${String(r.status)} stdout ${JSON.stringify(r.stdout)} oracle ${JSON.stringify(b.oracle)}`
              : b.diags.map((d) => `${d.code} ${d.message.slice(0, 160)}`).join(" | "),
          });
        }
      }
    } finally {
      if (prev === undefined) delete process.env[ARM];
      else process.env[ARM] = prev;
    }
  }, 1_800_000);

  test.for(WRAPPED.map((p) => [p.name, p] as const))("answers as Node does: %s", ([name, p]) => {
    if (p.lifted !== undefined) expect(LIFTED.get(name), `${name}: locals in module storage`).toBe(p.lifted);
    for (const backend of LANES) {
      const r = RESULT.get(`${name}:${backend}`)!;
      expect(r.matched, `${name} (${backend}): ${r.detail}`).toBe(true);
    }
  });
});
