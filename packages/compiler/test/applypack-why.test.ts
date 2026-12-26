/* The SCRIPTC_APPLYPACK_WHY instrument, tested — on the same ground
 * unionslot-why.test.ts states: an instrument whose only proof is that
 * somebody looked at its output once is not an instrument.
 *
 * WHAT IT IS FOR. `fn.apply(thisArg, pack)` with a RUNTIME-LENGTH pack has
 * five independent ways to be refused and one way to be built, and the
 * fence's own text names none of them — it says "Function.prototype.apply on
 * a compiled function value", which is true of the closed sites too. The one
 * a reader must be able to see is `receiver-parameter-not-dyn`: a non-dyn
 * parameter reached by a SHORT pack throws where Node passes `undefined` and
 * lets the body make NaN, and keeping that divergence OUT of a path that used
 * to refuse is the whole soundness argument for the arm. A reader who cannot
 * tell it from "the receiver never lowered" cannot check the argument.
 *
 *   CLOSED-BY=dyn-apply-pack            boxed and routed to scr_dyn_invoke;
 *   NOT-CLOSED=receiver-parameter-not-dyn:[kinds]   the armed half;
 *   NOT-CLOSED=receiver-not-a-func:dyn              a builtin function VALUE (a dyn), no compiled func;
 *   (and receiver-not-a-func / receiver-has-an-island-rest-abi /
 *    receiver-does-not-box / operands-do-not-reach-dyn / receiver-did-not-lower,
 *    which no reduction in this file produces — they are named here so a
 *    reader knows the population is six, not three.)
 *
 * The STATIC spellings must produce NO row at all: an array-literal `apply`
 * and a `call` both compute a static argument list and never reach the arm.
 * That is the armed half of the instrument itself — one that printed a row
 * for every `apply` would pass every assertion above. */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { loadProgram } from "../src/frontend/program.js";
import { lowerToIr } from "../src/frontend/lowering/lowerer.js";

/** Lower `source` as PLAIN JS and return the instrument's rows. `on` selects
 * whether the env dial is set, because "off by default" is half the
 * contract. The dial writes to stderr, not console.error, so the capture is
 * a process.stderr.write patch rather than unionslot-why's console patch. */
function applypackRows(source: string, on: boolean): string[] {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-applypack-"));
  const entry = join(dir, "main.js");
  writeFileSync(entry, source);
  const captured: string[] = [];
  const realWrite = process.stderr.write.bind(process.stderr);
  const previous = process.env["SCRIPTC_APPLYPACK_WHY"];
  if (on) process.env["SCRIPTC_APPLYPACK_WHY"] = "1";
  else delete process.env["SCRIPTC_APPLYPACK_WHY"];
  (process.stderr as unknown as { write: (s: string) => boolean }).write = (s: string): boolean => {
    captured.push(String(s));
    return true;
  };
  try {
    const load = loadProgram(entry);
    // Some of these literals are EXPECTED to be refused; lowerToIr returns
    // its diagnostics rather than throwing, so nothing here inspects them.
    lowerToIr(load.program, load.entry, load.moduleOrder);
  } finally {
    (process.stderr as unknown as { write: typeof realWrite }).write = realWrite;
    if (previous === undefined) delete process.env["SCRIPTC_APPLYPACK_WHY"];
    else process.env["SCRIPTC_APPLYPACK_WHY"] = previous;
  }
  return captured
    .join("")
    .split("\n")
    .filter((l) => l.startsWith("APPLYPACK "));
}

/* Five call sites, one per outcome, and every expected value below is
 * readable off these twenty lines rather than off the implementation.
 *
 *   packOpen    an untyped parameter — the func type is all-dyn, so the box
 *               and the dyn dispatch are the answer. CLOSED.
 *   packTyped   the SAME call with a JSDoc `number` parameter. JSDoc is not
 *               enforced by Node, and `typed.apply` USES the function as a value
 *               (a function that escapes, jsdoc-param-plan.ts), so its parameter
 *               is the checked-dynamic slot and the short pack passes `undefined`
 *               exactly as Node does. CLOSED, like the untyped one.
 *   packDefault a parameter that is typed by its DEFAULT (`a = 0`) in a function
 *               that escapes: no caller proves the type, so the slot is the
 *               checked-dynamic one. Node passes `undefined` for a short pack and
 *               the default fills it. CLOSED.
 *   packDeclared the same under an inline `@type {number}`, which keeps the
 *               slot typed: the boxed thunk would dynCHECK a non-dyn slot.
 *               Kept out, by name.
 *   packStdlib  a STDLIB member (`Object.prototype.toString`), which is a
 *               builtin function value (a dyn), not a compiled func: the arm
 *               declines and the fence below keeps its own message.
 *   litApply    the ARRAY-LITERAL spelling — a static list, so the direct
 *               call above the arm claims it and NO row is produced.
 *   plainCall   `.call(...)` — always a static list, same silence. */
const SOURCE = `
function pack(n) { var t = new Array(n); for (var i = 0; i < n; i++) t[i] = i; return t; }
function open(a) { return a }
/** @param {number} a */
function typed(a) { return a * 1 }
function typedDefault(a = 0) { return a * 1 }
function declaredDefault(/** @type {number} */ a = 0) { return a * 1 }
open.apply(null, pack(1));
typed.apply(null, pack(1));
typedDefault.apply(null, pack(1));
declaredDefault.apply(null, pack(1));
Object.prototype.toString.apply(null, pack(1));
open.apply(null, [7]);
open.call(null, 7);
console.log(typeof open, typeof typed, typeof typedDefault, typeof declaredDefault);
`;

test("the instrument names the VERDICT at every runtime-length apply, and nothing at the static ones", () => {
  const rows = applypackRows(SOURCE, true);
  // Lowering runs collection more than once, so a site can be reported
  // repeatedly; the CLAIM is about the distinct rows.
  const distinct = [...new Set(rows)].sort();
  const why = `rows:\n${distinct.join("\n")}`;

  // FIVE sites reach the arm — the two static spellings do not.
  expect(distinct.length, why).toBe(5);

  const closed = distinct.filter((l) => l.includes(" CLOSED-BY=dyn-apply-pack"));
  expect(closed.length, why).toBe(3);
  expect(closed.some((l) => l.includes("typedDefault.apply(null, pack(1))")), why).toBe(true);
  expect(closed.some((l) => l.includes("open.apply(null, pack(1))")), why).toBe(true);
  /* The JSDoc receiver is CLOSED since the JSDoc plan: `.apply` makes it escape, so its parameter is dyn. (Before, the claim was trusted and
   * this row was the NOT-CLOSED one; the divergence it guarded, a short pack throwing where Node makes NaN, is gone with the claim.) */
  expect(closed.some((l) => l.includes("typed.apply(null, pack(1))")), why).toBe(true);

  /* THE ARMED HALF. The typed receiver must be refused, and the reason must
   * NAME the parameter kinds — `f64` here — rather than any of the other
   * four declines. This is the assertion that would fail if the all-dyn gate
   * were ever relaxed, which is the one change that would import a measured
   * Node divergence into a path that refuses today. */
  const typed = distinct.filter((l) => l.includes("NOT-CLOSED=receiver-parameter-not-dyn"));
  expect(typed.length, why).toBe(1);
  expect(typed[0], why).toContain("declaredDefault.apply(null, pack(1))");
  expect(typed[0], why).toMatch(/receiver-parameter-not-dyn:\[[a-z0-9,]+\]/);
  expect(typed[0], why).not.toContain("[dyn]");

  /* A STDLIB member (`Object.prototype.toString`) has no compiled function
   * value: it lowers to the runtime's builtin function VALUE, a dyn, not a
   * `func`. The arm must decline there (receiver-not-a-func:dyn) and DISCARD
   * what it captured — the fence is still the answer and it names the working
   * spelling. */
  const stdlib = distinct.filter((l) => l.includes("NOT-CLOSED=receiver-not-a-func:dyn"));
  expect(stdlib.length, why).toBe(1);
  expect(stdlib[0], why).toContain("Object.prototype.toString.apply(null, pack(1))");

  // NOTHING from the two static spellings, and that is the instrument's own
  // armed half: a dial that printed a row for every `apply` would satisfy
  // every assertion above.
  for (const l of distinct) {
    expect(l, why).not.toContain("[7]");
    expect(l, why).not.toContain(".call(");
  }

  // Every row is keyed file:line:col — the same spelling the other dials use.
  for (const l of distinct) expect(l).toMatch(/^APPLYPACK \S+main\.js:\d+:\d+ (CLOSED-BY|NOT-CLOSED)=/);
});

test("the instrument is silent with the dial unset", () => {
  expect(applypackRows(SOURCE, false)).toEqual([]);
});
