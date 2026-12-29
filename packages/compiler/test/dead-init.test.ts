/* The dead-initializer pass (ir/dead-init.ts): a never-read module const whose initializer is provably pure is not built.
 *   - positive controls: an unused const built by a pure table builder, or by Object.keys/values/entries + map/filter/fromEntries over a static record, is
 *     DROPPED (the `assign` leaves its `%init` function) and the module still validates;
 *   - negative controls: a read const, a const whose initializer calls a function that writes a module counter, a const read only through a function never
 *     called (a read), a mutable binding and a const whose initializer cannot be seen through are KEPT, each with its reason;
 *   - SCRIPTC_DEADINIT=off drops nothing. */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { loadProgram } from "../src/frontend/program.js";
import { lowerToIr } from "../src/frontend/lowering/lowerer.js";
import { validateModule } from "../src/ir/validate.js";
import { deadInitPass, removeOrphans } from "../src/ir/dead-init.js";
import type { IrModule } from "../src/ir/nodes.js";

function lower(files: Record<string, string>): IrModule {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-deadinit-"));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  const load = loadProgram(join(dir, "main.ts"));
  try {
    const r = lowerToIr(load.program, load.entry, load.moduleOrder);
    if (r.module === null) throw new Error(`lowering refused: ${r.diagnostics.map((d) => `${d.code} ${d.message}`.slice(0, 160)).join(" | ")}`);
    return r.module;
  } finally {
    load.dispose();
  }
}

const TABLE = `
const SRC: Record<string, { code: number }> = { a: { code: 1 }, b: { code: 2 } };
function view(): Record<string, { c: number }> {
  const out: Record<string, { c: number }> = {};
  for (const [k, v] of Object.entries(SRC)) out[k] = { c: v.code * 2 };
  return out;
}
export const GONE_VIEW = view();
export const GONE_KEYS = Object.keys(SRC).map((k) => k + "!");
export const GONE_FROM = Object.fromEntries(Object.entries(SRC).map(([k, v]) => [k, v.code]));
export const KEPT_USED = view();
export let KEPT_MUT = [1, 2];
let calls = 0;
function bump(): number[] { calls += 1; return [calls]; }
export const KEPT_IMPURE = bump();
function lateRead(): number { return GONE_LATE.length; }
export const GONE_LATE = [1, 2, 3];
console.log(Object.keys(KEPT_USED).length, calls, KEPT_MUT.length, typeof lateRead);
`;

afterEach(() => delete process.env["SCRIPTC_DEADINIT"]);

const verdict = (r: ReturnType<typeof deadInitPass>, name: string): string => {
  if (r.dropped.some((d) => d.endsWith(`.${name}`))) return "drop";
  const k = r.kept.find((x) => x.id.endsWith(`.${name}`));
  return k !== undefined ? `keep: ${k.reason}` : "not a candidate";
};

test("an unused pure table build is dropped; a read const, an impure call, a mutable binding and a binding read by a function are kept", () => {
  const m = lower({ "main.ts": TABLE });
  const r = deadInitPass(m);
  expect(verdict(r, "GONE_VIEW")).toBe("drop");
  expect(verdict(r, "GONE_KEYS")).toBe("drop");
  expect(verdict(r, "GONE_FROM")).toBe("drop");
  expect(verdict(r, "KEPT_USED")).toBe("not a candidate"); // read in main
  expect(verdict(r, "KEPT_MUT")).toBe("not a candidate"); // mutable binding
  expect(verdict(r, "KEPT_IMPURE")).toMatch(/^keep: /); // the call writes a module counter
  expect(verdict(r, "GONE_LATE")).toBe("not a candidate"); // lateRead() names it: a read, even if never called
  // the assign is gone from the init function, and the module still validates
  const init = m.functions.filter((f) => f.name.startsWith("%init."));
  const assigned = JSON.stringify(init.map((f) => f.body));
  expect(assigned.includes("GONE_VIEW")).toBe(false);
  expect(assigned.includes("KEPT_USED")).toBe(true);
  expect(validateModule(m)).toEqual([]);
});

// The multi-file cases (a re-exported const no importer reads: dropped; a const read through a namespace object: kept) are corpus rows 25612 and 25614, which
// go through the CLI module resolution the unit lowering helper does not have.

test("SCRIPTC_DEADINIT=off drops nothing", () => {
  process.env["SCRIPTC_DEADINIT"] = "off";
  const r = deadInitPass(lower({ "main.ts": TABLE }));
  expect(r.dropped).toEqual([]);
});

// deadinit2: a record shape that also has a dyn cast keeps a view arm in every `Object.entries` over it. The arm is dead when the iterated record is a
// frozen literal confined to read-only uses; it is live (kept) when the table is boxed to a dyn first or the iteration is over a Proxy.
const VIEWED = (extra: string, table: string): string => `
const SPEC = ${table};
type Spec = typeof SPEC;
type Cfg = { code: number; type: string; defaultValue: number | boolean | string };
function fromJson(s: string): Spec { return JSON.parse(s) as Spec; }
function build(spec: Spec): Record<string, { c: number; t: string; d: number | boolean | string }> {
  const view = {} as Record<string, { c: number; t: string; d: number | boolean | string }>;
  for (const [name, entry] of Object.entries(spec)) view[name] = Object.freeze({ c: entry.code, t: entry.type, d: entry.defaultValue });
  return Object.freeze(view);
}
${extra}
export const UNUSED_VIEW = build(SPEC);
const other = fromJson("{}");
console.log(SPEC.alpha.code, other);
`;
const FROZEN = `Object.freeze({ alpha: Object.freeze({ code: 1, type: "int", defaultValue: 10 }), beta: Object.freeze({ code: 2, type: "bool", defaultValue: false }), gamma: Object.freeze({ code: 3, type: "string", defaultValue: "g" }) })`;

test("an unused view built by Object.entries over a read-only frozen table is dropped; boxing the table to a dyn first keeps it", () => {
  expect(verdict(deadInitPass(lower({ "main.ts": VIEWED("", FROZEN) })), "UNUSED_VIEW")).toBe("drop");
  // positive control for the negative below: the same program with the table escaping to dyn code must be KEPT (the view arm may then be live)
  const kept = verdict(deadInitPass(lower({ "main.ts": VIEWED("const boxed: unknown = SPEC; console.log(typeof boxed);", FROZEN) })), "UNUSED_VIEW");
  expect(kept).toMatch(/^keep: /);
});

// The init-order cases (table boxed by a module that runs after the view's module: dropped; before it: kept) are multi-file, so they are corpus rows 25698 and 25699.

// The functions only a dropped initializer named go with it: they would be compiled, with every converter they ask for, and then discarded by the linker.
const ORPHANS = (extra: string): string => `
function shared(n: number): number { return n + 1; }
function inner(n: number): number { return n * 2; }
function outer(n: number): number { return inner(shared(n)); }
function even(n: number): boolean { return n === 0 ? true : odd(n - 1); }
function odd(n: number): boolean { return n === 0 ? false : even(n - 1); }
function quoted(n: number): number { return n + 3; }
class Box { tag = 1; }
export const GONE_CHAIN = [outer(1)];
export const GONE_QUOTED = [quoted(1)];
${extra}
console.log(shared(1), "quoted", new Box().tag);
`;

const names = (m: IrModule): string[] => m.functions.map((f) => f.name);
const has = (m: IrModule, short: string): boolean => names(m).some((n) => n === short || n.endsWith(`.${short}`));

test("a function only a dropped initializer named is removed; a shared one and a quoted one stay", () => {
  const m = lower({ "main.ts": ORPHANS("") });
  for (const f of ["shared", "inner", "outer", "quoted"]) expect(has(m, f), f).toBe(true);
  const r = deadInitPass(m);
  expect(verdict(r, "GONE_CHAIN")).toBe("drop");
  expect(has(m, "outer")).toBe(false); // named by the dropped value only
  expect(has(m, "inner")).toBe(false); // named by an orphan only
  expect(has(m, "shared")).toBe(true); // main calls it too
  expect(has(m, "quoted")).toBe(true); // its name occurs as a string
  expect(validateModule(m)).toEqual([]);
});

// A recursive pair and a class member cannot come out of a pure initializer (recursion and function values are refused), so the removal is tested on its own.
// A recursive pair and a composed name cannot come out of a pure initializer (recursion and function values are refused), so the removal is tested on its own.
test("a pair that only names each other goes together; a name of any other shape than a plain function stays", () => {
  const m = lower({ "main.ts": ORPHANS("") });
  const stub = (name: string, calls: string): (typeof m.functions)[number] => ({ ...m.functions[0]!, name, body: [{ kind: "call", callee: calls }] as never });
  const composed = [`%${m.classes![0]!.name}.method`, "%m1.Some.method", "%unbound.Some.method%direct", "body%ns", "%Some.method%vt", "%Some.static:make", "%made.up:1"];
  m.functions.push(stub("pairA", "pairB"), stub("pairB", "pairA"), stub("%m7.held", "pairA"), ...composed.map((n) => stub(n, "free")), stub("free", "free"));
  const gone = removeOrphans(m, [{ callee: "pairA" }, { callee: "%m7.held" }, ...composed.map((callee) => ({ callee }))]);
  expect(gone.sort()).toEqual(["%m7.held", "pairA", "pairB"]);
  for (const n of [...composed, "free"]) expect(names(m), n).toContain(n);
});

// Static methods: `%Box.static:gone` is called by the dropped initializer only, and stays with the class it belongs to.
test("a static method called only from a dropped initializer stays, beside one read through the class value by a computed key", () => {
  const m = lower({
    "main.ts": `
class Box { tag = 1; static gone(n: number): number { return n + 1; } static kept(n: number): number { return n + 2; } }
export const GONE_STATIC = [Box.gone(1)];
const key = "kept" as "gone" | "kept";
function call(o: any, k: string): number { return o[k](2); }
console.log(call(Box, key), new Box().tag);
`,
  });
  const statics = (): string[] => names(m).filter((n) => n.includes("static:"));
  const before = statics();
  expect(before.some((n) => n.endsWith("gone")), before.join(" ")).toBe(true);
  expect(verdict(deadInitPass(m), "GONE_STATIC")).toBe("drop");
  expect(statics()).toEqual(before);
  expect(validateModule(m)).toEqual([]);
});

test("nothing is removed when the initializer stays", () => {
  const m = lower({ "main.ts": ORPHANS("").replace('console.log(shared(1), "quoted", new Box().tag);', 'console.log(shared(1), "quoted", GONE_CHAIN[0]);') });
  deadInitPass(m);
  expect(has(m, "outer") && has(m, "inner")).toBe(true);
});
