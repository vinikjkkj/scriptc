/* Liveness at suspension points: which locals a coroutine frame would have
 * to carry across each `await`/`yield`.
 *
 * WHY THIS EXISTS. A stackful fiber pays for a whole OS stack because it
 * preserves everything by construction. A stackless frame preserves only
 * what is LIVE ACROSS the suspension, so the frame's size — and therefore
 * whether the transformation pays at all — is exactly the question this
 * answers. It is an ANALYSIS: IR in, sets out. It builds no IR, so it
 * cannot trip the validator, and it is independent of any codegen design.
 *
 * SHAPE. Backward dataflow, syntax-directed over `IrStmt[]`, with a
 * fixpoint on loop bodies — the same walk shape as library/int-infer.ts's
 * forward abstract interpretation, which is this repo's proof that a
 * fixpoint over the statement tree works without materialising a CFG.
 * Liveness runs backwards instead of forwards; the loop/label bookkeeping
 * is otherwise the same.
 *
 * THE ERROR DIRECTION MATTERS. Over-approximating the live set costs a
 * frame slot. UNDER-approximating it drops a value the resumed body still
 * reads — a use-after-free. So every uncertainty here resolves toward
 * "live", and each place where that is deliberate is marked CONSERVATIVE.
 *
 * ONLY EIGHT NODE KINDS NAME A LOCAL — `varRef`, `incDec`, `assignExpr`,
 * `closure` (captures) among expressions; `varDecl`, `assign`, `forOf`,
 * `rethrow` among statements. The other 117 IrStmt/IrExpr arms matter only
 * for TRAVERSAL, which is why the collectors below walk the node graph
 * generically (the `writesLocal` precedent in analysis.ts): a generic walk
 * cannot forget an arm, because it never enumerates them. Bodies reached
 * only by NAME — a call's callee, a closure's `fnName` — are correctly not
 * descended into: lambdas are lifted, so they cannot name this frame's
 * locals except through `captures`, which IS read here. */
import type { IrExpr, IrFunction, IrStmt, IrType, SrcLoc } from "./nodes.js";
import { isRefCounted, typeKey } from "./nodes.js";
import {
  SUSPENDING_NODE_KINDS,
  SUSPENDING_LIB_CALLS,
  STACKLESS_LOWERABLE_LIB_CALLS,
  libCallPointKind,
  type StacklessLowerableLibCall,
  type SuspensionPointKind,
} from "./suspends.js";

/** One suspension point and what a frame would have to hold across it. */
export interface SuspensionPoint {
  /** The IR node kind that suspends. */
  /** What suspends here. NOT the IR node kind: a lowerable suspending
   * libCall has node kind `"libCall"` and contributes `libCall:<fn>`. The
   * union is derived from the lowerable list in suspends.ts and bound to a
   * runtime enumeration in both directions. */
  kind: SuspensionPointKind;
  loc: SrcLoc;
  /** THE IR NODE THAT SUSPENDS -- this point's IDENTITY, and the only thing
   * about a point that is unique by construction.
   *
   * IT IS HERE BECAUSE (kind, position) IS NOT AN IDENTITY and a build said
   * so. `.then(cb)` where `cb` returns `Promise<T>` lowers to a synthesized
   * `%fnN_then` adapter that awaits the receiver AND awaits the handler's
   * result, and lower-calls.ts stamps BOTH awaits with the `.then` call's own
   * `loc` -- there is no other position to give a node the source does not
   * contain. Two `awaitExpr` at one range: the LLVM emitter's point table
   * collided them and threw, and the whole of the user's app182 stopped at the
   * first one. The analysis had the two apart all along; the walk already
   * holds the node (`FoundSuspension.node`) and this field had merely been
   * dropped on the way out.
   *
   * THE WALK AND THE EMITTER SEE THE SAME OBJECTS, which is what makes this a
   * key at all: `coroPlans` is computed in LlEmitter's constructor over the
   * very `mod.functions` it goes on to emit, and nothing between clones the
   * IR. A `finally` body emitted once per completion path re-walks the SAME
   * node array, so every copy seats on one point -- the multiplicity the state
   * table carries, unchanged.
   *
   * A SYNTHESIZED NODE IS STILL FINE. What this field needs is not that a node
   * came from source but that the analysis and the emitter reach the same
   * object, and a lifted adapter's body is built once and then read twice.
   *
   * NOT SERIALIZED. No consumer of `SuspensionPoint` stringifies one, and an
   * IR node is cyclic through its types -- a reader adding a JSON dump of a
   * plan must project the fields it wants rather than hand this one to
   * `JSON.stringify`. */
  node: object;
  /** `IrLocal.id`s live ACROSS this point: read after it resumes, or held
   * by a box a closure still references. Excludes the locals this very
   * statement defines — they do not exist yet when it suspends. */
  live: ReadonlySet<string>;
  /** The locals a park must NOT release (every other owned local is dead across this point and may be released
   * before the park instead of being carried through it): `live` refined for an `await` nested in a larger
   * expression. `live` widens a nested point to every local the whole enclosing expression reads; the reads inside
   * the await's OWN operand all happen before the park, so a local read only there is dead across it. A local the
   * operand hands to a runtime call (`libCall`) is always kept: a runtime operation may hold the borrowed pointer
   * for as long as it is pending, and only this frame's reference keeps the value alive meanwhile. Absent on a
   * point this refinement does not cover (a libCall suspension, a yield): nothing there is released. */
  keepAtPark?: ReadonlySet<string>;
  /** True when the suspension sits nested inside a larger expression, so
   * operands evaluated BEFORE it are already materialised in temporaries
   * the frame must also hold. `live` is exact when this is false. */
  nestedInExpression: boolean;
  /** D1 — the straight-line class the first codegen slice lowers: an
   * `await` that is the ROOT of its statement's expression (`await e;` or
   * `const v = await e;`), with no loop and no try/catch/finally between it
   * and the function. A function is only stackless-eligible when EVERY one
   * of its points is D1: the hybrid is per FUNCTION, not per site, because
   * a frame that is half state machine and half stack is neither. */
  straightLine: boolean;
  /** WHY this point is not straight-line, empty when it is. Scoping a later
   * slice needs the REASON, not the verdict: a function blocked by a loop
   * AND by a nested point is not bought by closing loops, and counting
   * verdicts cannot tell those apart. */
  blockers: string[];
  /** How many `forOf` loops enclose this point. A `forOf` names ONLY its
   * binding — its iterable reference and cursor are backend-internal and
   * are not IrLocals, so they cannot appear in `live` however correct the
   * dataflow is. Each one is nevertheless real frame state a resumed body
   * needs, so a frame estimate must add them: the measured cost is the
   * iterable pointer plus the cursor, per enclosing loop. */
  enclosingForOf: number;
}

export interface FnLiveness {
  fnName: string;
  points: SuspensionPoint[];
  /** The union over every point: the frame's local slots. */
  frameLocals: ReadonlySet<string>;
  /** The deepest `forOf` nesting over any suspension point — see
   * SuspensionPoint.enclosingForOf for why these are not in `frameLocals`. */
  maxEnclosingForOf: number;
}

/* Read from the one authoritative enumeration rather than restated here.
 * The previous local copy omitted `async.hop`, which suspends but is a
 * libCall rather than a node kind, and that omission admitted fifteen
 * functions to a lane that cannot lower them. See ir/suspends.ts. */
const SUSPENSION_KINDS: ReadonlySet<string> = new Set<string>(SUSPENDING_NODE_KINDS);

/* ── generic collectors ──────────────────────────────────────────────── */

/** Adds every local READ by this node graph to `out`, plus every local a
 * `closure` captures: a capture keeps the box alive for as long as the
 * closure can be called, which this analysis cannot bound (CONSERVATIVE). */
function readsOf(node: unknown, out: Set<string>): void {
  const seen = new Set<object>();
  const walk = (n: unknown): void => {
    if (n === null || typeof n !== "object") return;
    if (seen.has(n)) return;
    seen.add(n);
    if (Array.isArray(n)) {
      for (const x of n) walk(x);
      return;
    }
    const rec = n as Record<string, unknown>;
    const kind = rec["kind"];
    if (kind === "varRef" || kind === "incDec") {
      const id = rec["localId"];
      if (typeof id === "string") out.add(id);
    } else if (kind === "closure") {
      const caps = rec["captures"];
      if (Array.isArray(caps)) {
        for (const c of caps) if (typeof c === "string") out.add(c);
      }
    }
    // `assignExpr` WRITES localId but still reads its `value`; the generic
    // descent below covers the value and correctly does not add the target.
    for (const k in rec) walk(rec[k]);
  };
  walk(node);
}

/** `readsOf` over `root`, skipping the whole subtree of the node `skip` (an await's own operand is not read AFTER
 * that await's park). The same read set otherwise: varRef, incDec, closure captures. */
function readsOfExcept(root: unknown, skip: object, out: Set<string>): void {
  const seen = new Set<object>();
  const walk = (n: unknown): void => {
    if (n === null || typeof n !== "object") return;
    if (n === skip) return;
    if (seen.has(n)) return;
    seen.add(n);
    if (Array.isArray(n)) {
      for (const x of n) walk(x);
      return;
    }
    const rec = n as Record<string, unknown>;
    const kind = rec["kind"];
    if (kind === "varRef" || kind === "incDec") {
      const id = rec["localId"];
      if (typeof id === "string") out.add(id);
    } else if (kind === "closure") {
      const caps = rec["captures"];
      if (Array.isArray(caps)) {
        for (const c of caps) if (typeof c === "string") out.add(c);
      }
    }
    for (const k in rec) walk(rec[k]);
  };
  walk(root);
}

/** Adds every local read inside a `libCall` (a runtime operation) within `root`. */
function libCallReadsOf(root: unknown, out: Set<string>): void {
  const seen = new Set<object>();
  const walk = (n: unknown): void => {
    if (n === null || typeof n !== "object") return;
    if (seen.has(n)) return;
    seen.add(n);
    if (Array.isArray(n)) {
      for (const x of n) walk(x);
      return;
    }
    const rec = n as Record<string, unknown>;
    if (rec["kind"] === "libCall") readsOf(rec, out);
    for (const k in rec) walk(rec[k]);
  };
  walk(root);
}

interface FoundSuspension {
  node: Record<string, unknown>;
  /** Nested for LIVE-SET purposes, and that is now the ONLY thing nesting
   * decides. The live set keeps its conservative widening: over-spilling
   * costs frame bytes, under-spilling is a use-after-free, and this file has
   * already paid for that twice.
   *
   * THERE WAS A SECOND FIELD HERE, `blocked`, which kept a nested suspension
   * off the lane entirely. The hazard it guarded was never the POSITION. A
   * suspension nested in a larger expression left the already-evaluated
   * operands in C locals, and a park returns to the scheduler, so those
   * locals died -- but only the ones nothing spilled. emitCoroAwait spills
   * the emitter's RC frames, and newTemp joined a temp to its frame only
   * when it was refcounted, so a `double` was lost and a `ScrStr *` was not.
   * That is why `j2n(n1(8), await pf(3))` answered NaN while
   * `j2s(s1("S"), await pf(3))` answered correctly, and why
   * `j2n(await pf(3), n1(8))` -- the same position, await first -- was right
   * all along.
   *
   * newTemp registers every temp now, so nothing is left for the position to
   * protect against and the field is GONE rather than always-false. What
   * replaces it is not a list: stackless-values reads the emitted C of every
   * converted body and fails on any temp established before a resume label
   * and read after it without a reload. */
  nested: boolean;
  /** The POINT kind, resolved here rather than re-derived by the caller.
   * For a node-kind suspension it is the node's own `kind`; for a lowerable
   * suspending libCall the node kind is the useless `"libCall"`, so the
   * point kind names the CALL. One resolution site, so the two cannot
   * drift. */
  pointKind: SuspensionPointKind;
}

/** Every suspension node inside this expression tree, with whether it sits
 * nested under another expression rather than at the root. */
/** How many sub-expressions this node evaluates.
 *
 * THE SOLE-OPERAND FENCE, AND WHY IT IS COMPUTED RATHER THAN LISTED. The
 * nesting conservatism above exists for exactly one reason, and the comment
 * at recordPoints states it: operands evaluated BEFORE the suspension are
 * already materialised and ones AFTER are still to come, and the IR carries
 * no evaluation-order contract a generic walk could read. Where the await is
 * the node's ONLY operand there is no before and no after -- the wrapper just
 * consumes the resumed value -- so there is nothing for the conservatism to
 * protect and the nesting is purely positional.
 *
 * That is a PRECONDITION ABOUT THE SHAPE OF THE IR, and this file does not
 * own it: another pass could give a node that is unary today a second operand
 * tomorrow. A hardcoded list of "unary kinds" would keep saying yes after
 * that change, liveness would stop spilling something that had begun to need
 * it, and the failure is a use-after-free -- the same class as the two
 * under-approximations already paid for here. So the count is RE-DERIVED from
 * the node on every visit instead of remembered. A node that grows a second
 * operand stops being transparent the moment it does, with no edit here and
 * no way to forget.
 *
 * Measured over zapo-rest before it was written: the sole-operand group is
 * 207 of the 302 nested points, across 88 functions, and `dynFrom.value`
 * alone is 131 of them -- 117 in one file, route handlers declared `any`
 * whose `return await f()` is already in the slice and blocked only by the
 * dyn conversion sitting on the result. */
/** Operands reachable through `v` WITHOUT passing through another node.
 *
 * SEEING THROUGH AN ENTRY. Some nodes hold their children in plain entry
 * objects that carry no `kind` of their own -- a recordLit's `fields` are
 * {name, value} pairs. A count that only looks for `kind` one level down
 * reads such a node as ZERO operands, and zero is not one, so the node never
 * becomes transparent. Nothing breaks; the node is simply INVISIBLE to the
 * rule rather than rejected by it, and invisibility leaves no red to find.
 *
 * SWEPT, not guessed, over both populations: exactly four shapes in the IR
 * count zero for this reason. `recordLit.fields` is the one with occupancy
 * (16 suspensions in zapo-rest, 12 across 7 corpus files) and is what this
 * buys. `switch.cases` holds suspensions too; it USED to be rejected loudly
 * by a switchDepth counter, which is gone now that a switch case body is in
 * the slice, so seeing through it still changes nothing but for the opposite
 * reason -- those points are admitted on their own terms. `dynObjLit.fields` and
 * `mapNew.seed` have the property with measured ZERO occupancy in both
 * populations and are recorded as capacity, not occupancy.
 *
 * Counting stops AT a node rather than descending into it: a kinded child is
 * one operand whatever it contains. So `{ v: await f() }` counts 1 and is
 * transparent, while `{ a: g(), b: await f() }` counts 2 and is not -- which
 * is the same before/after argument the sole-operand fence already makes,
 * now able to see the shape it was blind to. */
function countOperands(v: unknown, depth = 0): number {
  if (depth > 4 || v === null || typeof v !== "object") return 0;
  if (Array.isArray(v)) {
    let n = 0;
    for (const x of v) n += countOperands(x, depth + 1);
    return n;
  }
  if ("kind" in (v as object)) return 1; // a node is ONE operand; do not descend
  let n = 0;
  for (const k in v as Record<string, unknown>) {
    if (k === "loc" || k === "type") continue;
    n += countOperands((v as Record<string, unknown>)[k], depth + 1);
  }
  return n;
}

function operandCount(rec: Record<string, unknown>): number {
  let n = 0;
  for (const k in rec) {
    if (k === "loc" || k === "type") continue;
    n += countOperands(rec[k]);
  }
  return n;
}

/** Does this expression contain a suspension point (an await, a yield or a lowerable suspending libCall)? */
export function containsSuspension(root: IrExpr | null): boolean {
  return suspensionsOf(root).length > 0;
}

function suspensionsOf(root: IrExpr | null): FoundSuspension[] {
  const out: FoundSuspension[] = [];
  if (root === null) return out;
  const seen = new Set<object>();
  const walk = (n: unknown, depth: number): void => {
    if (n === null || typeof n !== "object") return;
    if (seen.has(n)) return;
    seen.add(n);
    if (Array.isArray(n)) {
      for (const x of n) walk(x, depth);
      return;
    }
    const rec = n as Record<string, unknown>;
    const kind = rec["kind"];
    const nodeSusp = typeof kind === "string" && SUSPENSION_KINDS.has(kind);
    // A LOWERABLE suspending libCall is a point too, and nothing but this
    // line makes it one. Its node kind is "libCall", so the SUSPENSION_KINDS
    // test above cannot see it -- which is exactly why `async.hop` had no
    // state index, no live set and no dispatch case for as long as it was
    // judged only by `hasFiberOnlySuspender`. A FIBER-ONLY libCall is still
    // not a point: it keeps its whole function off the lane instead.
    const libSusp =
      kind === "libCall" &&
      typeof rec["fn"] === "string" &&
      STACKLESS_LOWERABLE_LIB_CALLS.has(rec["fn"]);
    const isSusp = nodeSusp || libSusp;
    if (isSusp) {
      out.push({
        node: rec,
        nested: depth > 0,
        pointKind: libSusp
          ? libCallPointKind(rec["fn"] as StacklessLowerableLibCall)
          : (kind as SuspensionPointKind),
      });
    }
    // A node with exactly ONE operand is transparent to nesting: see
    // operandCount. Belt and braces on a fence this file does not own -- the
    // classification and the count come from the same call, so they cannot
    // drift, and anything that reintroduces a remembered list trips here.
    const operands = operandCount(rec);
    const transparent = !isSusp && operands === 1;
    if (transparent && operands !== 1) {
      throw new Error(`liveness: sole-operand fence voided for ${String(kind)} (${operands} operands)`);
    }
    for (const k in rec) {
      if (k === "loc" || k === "type") continue;
      // `depth` still tracks nesting for the LIVE SET, which keeps its
      // conservative widening. A sole-operand wrapper stays transparent for
      // the same reason it always was: the await is the node's only operand,
      // so there is no before and no after to widen for.
      const free = isSusp || transparent;
      walk(rec[k], free ? depth : depth + 1);
    }
  };
  walk(root, 0);
  return out;
}

/* ── the backward walk ───────────────────────────────────────────────── */

interface Ctx {
  /** Locals that live in a refcounted box because a closure captures them.
   * A write never kills one: the box is shared, so the frame must keep the
   * pointer regardless of what the declaring function last stored. */
  boxed: ReadonlySet<string>;
  points: SuspensionPoint[];
  /** Enclosing `forOf` depth at the statement currently being walked. */
  forOfDepth: number;
  /** Enclosing loop depth (any loop kind) and try/catch/finally depth. Both
   * disqualify a point from D1: a loop needs its back-edge state in the
   * frame, a try needs its handler region re-established on resume. */
  loopDepth: number;
  tryDepth: number;
  /** FINALLY IS NOT TRY, and it gets its own counter so the census can name
   * the reason instead of hiding it under another label.
   *
   * try/catch is cheap here because the lowering has no setjmp: the handler
   * is a C label in the same function and the unwind is an ordinary jump on
   * a pending check, so a resume label inside a try body is reachable and
   * costs the frame nothing. `finally` is not: it runs on the normal path,
   * the exception path AND the pending-return path, so a suspension that it
   * can span needs the frame to carry its own exception cell -- which is the
   * difference between the thin frame and the fat one, and the whole reason
   * this lane is smaller than a fiber.
   *
   * Raised for TWO situations, because both need that cell and neither is
   * bought without it: a point sited INSIDE a finally body, and a point in a
   * try/catch body whose try HAS a finally (unwinding from it crosses the
   * finally with the exception still pending).
   *
   * It was ALSO a hole. This body used to be walked before tryDepth was
   * raised, so a suspension in a finally carried no blocker at all and
   * stacklessPlan accepted it -- on the lane that already shipped. Occupancy
   * was zero (0 of 652 accepted functions in zapo-rest, 0 of 392 across 227
   * corpus programs), so nothing reached it; a capacity is not an occupancy,
   * and this closes the capacity. */
  finallyBodyDepth: number;
  /** A `switch` is not a loop, but a resume label inside a case body puts
   * the state machine's re-entry inside the switch block. Legal C, but out
   * of the first slice's scope. */
  /** Set by the statement cases where the await may be the expression ROOT
   * (`exprStmt`, `varDecl`); false everywhere else, so a suspension in any
   * other statement position is never D1 however shallow it looks. */
  rootOk: boolean;
  /** The statement kind that owns the point being recorded -- set per
   * CALL, not per statement: `if` walks its branches before recording its
   * condition, so a per-statement field would name the last nested one. */
  stmtKind: string;
  /** Loop bodies are walked repeatedly to reach a fixpoint. Only the final
   * walk may record, or a two-await loop reports a point per iteration. */
  recording: boolean;
  /** Live-in of every enclosing `finally` body, innermost last. A `return`
   * inside a guarded try does NOT leave the function: every crossed finally
   * runs first, so whatever those bodies read is still live at the return.
   * Without this a suspension in the try reports an EMPTY live set — the
   * use-after-free direction. */
  finallys: Set<string>[];
  /** Live-in of every handler an exception raised at the current position
   * can enter: each enclosing catch body (for a point inside its try body)
   * and each enclosing finally body. A suspension RESUMES with a rejection
   * pending, and the rejection transfers control to the handler, which then
   * reads locals the normal continuation may have overwritten before reading
   * them -- `let f = false; try { await rejected; f = true; } catch {}` then
   * reading `f`. The normal path alone reports `f` dead across the await, the
   * frame does not carry it, and the handler reads an uninitialised slot. So
   * every point is live over these sets as well. Innermost last. */
  handlers: Set<string>[];
}

/** Live set at a loop's exit (for `break`) and at its header (for
 * `continue`). Mirrors int-infer.ts's LoopFrame. */
interface LoopFrame {
  labels: readonly string[];
  breakLive: Set<string>;
  continueLive: Set<string>;
}

function union(a: ReadonlySet<string>, b: ReadonlySet<string>): Set<string> {
  const out = new Set(a);
  for (const x of b) out.add(x);
  return out;
}

function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const x of a) if (!b.has(x)) return false;
  return true;
}

/** Record the live-across set for every suspension inside `exprs`, given
 * the live set that holds AFTER the statement and the locals the statement
 * itself defines. */
function recordPoints(
  ctx: Ctx,
  exprs: readonly (IrExpr | null)[],
  liveAfter: ReadonlySet<string>,
  defs: readonly string[],
  boxedUse: readonly string[] = [],
  rootOk = false,
  stmtKind = "?",
): void {
  ctx.rootOk = rootOk;
  ctx.stmtKind = stmtKind;
  if (!ctx.recording) return;
  const base = new Set(liveAfter);
  for (const d of defs) if (!ctx.boxed.has(d)) base.delete(d);
  // A boxed target is written THROUGH its box, so the box pointer is live
  // across a suspension sitting in the value being stored.
  for (const b of boxedUse) if (ctx.boxed.has(b)) base.add(b);
  // A rejection resumed into a handler: the handler's reads are live across
  // the suspension whatever the normal continuation does (see Ctx.handlers).
  for (const h of ctx.handlers) for (const id of h) base.add(id);
  for (const e of exprs) {
    const susps = suspensionsOf(e);
    if (susps.length === 0) continue;
    // CONSERVATIVE: for a suspension NESTED in a larger expression, operands
    // evaluated before it are already materialised and operands after it are
    // still to come. Rather than depend on per-arm operand ORDER (the IR
    // carries no evaluation-order contract a generic walk could read), every
    // local the whole enclosing expression reads is treated as live across.
    // Exact when `nested` is false, which is where almost every suspension
    // in real code sits.
    const enclosingReads = new Set<string>();
    if (e !== null && susps.some((s) => s.nested)) readsOf(e, enclosingReads);
    for (const s of susps) {
      const loc = s.node["loc"] as SrcLoc | undefined;
      let keepAtPark: Set<string> | undefined;
      // The one runtime call among them is the bare hop of `await <non-promise>`: it takes no argument, so the runtime holds no
      // pointer of ours across it.
      const hop = s.node["kind"] === "libCall" && s.node["fn"] === "async.hop";
      if ((s.node["kind"] === "awaitExpr" || s.node["kind"] === "awaitUnionExpr" || hop) && e !== null) {
        // The reads of the enclosing expression OTHER THAN this await's own operand (the operands of other
        // suspensions in the expression stay: they may run after this park).
        keepAtPark = new Set(base);
        if (s.nested) readsOfExcept(e, s.node, keepAtPark);
        libCallReadsOf(s.node["value"], keepAtPark);
      }
      ctx.points.push({
        kind: s.pointKind,
        loc: loc ?? { file: "", start: 0, end: 0 },
        // The identity. `loc` stays, and is now for READING a point (errors,
        // censuses) rather than for finding one -- which is why the zero
        // fallback beside it stopped being a hazard: two nodes the frontend
        // gave no position are still two nodes.
        node: s.node,
        live: s.nested ? union(base, enclosingReads) : new Set(base),
        ...(keepAtPark !== undefined ? { keepAtPark } : {}),
        nestedInExpression: s.nested,
        // D2d: an `awaitUnionExpr` is straight-line too, now that BOTH of its
        // arms have a stackless lowering -- the promise arm parks and the unit
        // arm takes the bare hop that cb3724ec6 built. It stays ONE point: the
        // two arms share a state and a resume label, and the resume tells them
        // apart by `sc_awaited`. See emitCoroUnionSuspend, which also records
        // why the countable invariant stops being "one park per point".
        //
        // D2c: a lowerable libCall point is straight-line on the same terms
        // as an `awaitExpr`. It is not a weaker case -- a bare hop carries no
        // operand at all, so there is no promise to own across the park and
        // nothing to take on the far side. What it still owes is the
        // position: inside a loop, a finally or a switch it is blocked for
        // exactly the reasons an await is.
        // D4: `finallyBodyDepth` is GONE from admission. A suspension inside a
        // finally body converts, which is the last point blocker retiring.
        // The body is emitted once per completion path, so one plan point
        // becomes several emitted states -- see emit-stmts.ts, where the
        // cursor is rewound per copy and the state table is not, and where
        // the old one-state-per-point EQUALITY became two inclusions.
        //
        // It survives as a frame-SIZE and diagnostic input the way
        // `enclosingForOf` did when it stopped being an admission input.
        // A `yieldExpr` is admitted alongside the await kinds, spelled through
        // `pointKind` rather than through a set of NODE KINDS: a yield's
        // pointKind IS its node kind, so the two agree here, and the one
        // spelling keeps the libCall arm -- which a node-kind set cannot
        // express at all -- from being quietly dropped.
        //
        // THIS IS THE ONLY PLACE THE ANSWER LIVES. ir/suspends.ts used to carry
        // a `STACKLESS_LOWERABLE_NODE_KINDS` set saying the same thing; it had
        // no consumer, and its doc comment went on asserting that
        // `awaitUnionExpr` could not be lowered long after the line below
        // admitted it. Deleted there, with the reason recorded in its place.
        //
        // WHAT IS ABSENT FROM THE LIST BELOW AND WHY, because an absence is a
        // decision and reads like an oversight. `genResume` / `agenResume` are
        // the CONSUMER side: neither actually suspends its caller
        // (scr_agen_next arms a promise and returns; scr_gen_resume switches in
        // and comes back before returning), so they are refused by a
        // classification rather than by a mechanism, and lifting them is a
        // separate slice that carries the scr_current question with it.
        //
        // SYNCHRONOUS generators only. The async form is refused at the
        // FUNCTION level below. The node kind alone cannot tell the two
        // flavours apart, which is why the refusal is not expressed here --
        // and the refusal CANNOT be expressed here for a second reason: an
        // `async function*` need not contain a `yield` at all, so there are
        // async generators with no `yieldExpr` point anywhere in them. A
        // point-level test is structurally unable to see them.
        //
        // WHAT THE REASON USED TO SAY, because it was wrong in a way worth
        // keeping: "its yield calls scr_await_hop inside
        // scr_agen_yield_settle and the hop is the one suspender this lane
        // declares it cannot lower". `async.hop` is on
        // STACKLESS_LOWERABLE_LIB_CALL_LIST (ir/suspends.ts) and lowers on
        // both backends. And the hop in question was never an IR node: an
        // `async.hop` libCall is minted only by the AWAIT desugar
        // (lower-exprs.ts), never by the yield lowering, so
        // hasFiberOnlySuspender could not have seen it even while the hop
        // was fiber-only. The sentence named a mechanism that was in the
        // runtime, not in the IR the gate reads.
        straightLine:
          ctx.rootOk &&
          (s.pointKind === "awaitExpr" ||
            s.pointKind === "awaitUnionExpr" ||
            s.pointKind === "yieldExpr" ||
            s.pointKind.startsWith("libCall:")),
        blockers: [
          // D2f: the last four statement positions join, as ONE slice because
        // they are DISJOINT -- no remaining function in the measured program
        // carries two of them, so their reach is additive exactly rather than
        // estimated. They are grouped by COST, not by nature:
        //
        //   `if`, `recordSet`, `bytesSet` are rootOk carve-outs, the same
        //   question `assign` was: a per-statement flag reading false where
        //   the lowering already evaluates the operand before it uses the
        //   result.
        //
        //   `switch` is NOT a rootOk -- it was a DEPTH blocker, like `loop`.
        //   It is free for the same reason `try` was: emitSwitch does not
        //   emit a C `switch` at all. It lowers to `sc_swcase_N_i` labels and
        //   `goto`s (emit-stmts.ts:1205), so a resume label inside a case
        //   body is an ordinary label in the function and there is no
        //   jump-into-a-switch question to answer.
        //
        //   The case-scoped NULL resets at the top of the statement
        //   (emit-stmts.ts:1219) are JUMPED OVER by a resume, which is the
        //   safe direction -- the frame's reload stands. Guarded by value and
        //   by RC rather than by this paragraph.
        //
        // D2e: a PLAIN loop is in. The dispatch goto jumps into the loop
          // body, which is the same "jump into a block" the `try` slice
          // already relies on, and a plain loop's carried state is ordinary
          // IrLocals the frame already holds.
          //
          // A `forOf` IS TOO, as of the cursor hoist, and the correction is
          // worth keeping because the premise was right while the conclusion
          // drawn from it was not. "Its iterable and its cursor are
          // backend-internal and are not IrLocals, so `live` cannot name
          // them" is TRUE -- and it does not follow that the FRAME cannot
          // hold them. newTemp pushes EVERY temp into the RC frame and a
          // park spills all of E.frames, independently of the live set, so
          // the iterable was being carried across suspensions all along.
          // Only the cursor was missing, and only because it was declared
          // straight into the C for-init and so registered nowhere. One
          // hoist, not a mechanism.
          //
          // `enclosingForOf` survives as a frame-SIZE input. It is no
          // longer an admission input.
          // D4 retired `finally:body`, which was the LAST point blocker. The
          // point-blocker vocabulary is now EMPTY: what remains are rootOk
          // carve-outs and unlowerable kinds, both of which are about the
          // point itself rather than its position. A census row asking for a
          // position blocker therefore reads 0 LEGITIMATELY from here on --
          // that is R1 in PREDICTION-d4.txt and not a counter that broke.
          ...(ctx.rootOk ? [] : ["rootOk:" + ctx.stmtKind]),
          ...(s.pointKind === "awaitExpr" ||
          s.pointKind === "awaitUnionExpr" ||
          s.pointKind === "yieldExpr" ||
          s.pointKind.startsWith("libCall:")
            ? []
            : ["kind=" + s.pointKind]),
        ],
        enclosingForOf: ctx.forOfDepth,
      });
    }
  }
}

/** Run `f` with `h` pushed as a handler live-in (see Ctx.handlers). */
function withHandler<T>(ctx: Ctx, h: Set<string>, f: () => T): T {
  ctx.handlers.push(h);
  try {
    return f();
  } finally {
    ctx.handlers.pop();
  }
}

/** Run `f` with recording suppressed — used for fixpoint iterations. */
function quiet<T>(ctx: Ctx, f: () => T): T {
  const was = ctx.recording;
  ctx.recording = false;
  try {
    return f();
  } finally {
    ctx.recording = was;
  }
}

/** Backward over a statement list: the live-in, given `liveOut`. */
function backStmts(
  ctx: Ctx,
  stmts: readonly IrStmt[],
  liveOut: ReadonlySet<string>,
  loops: readonly LoopFrame[],
): Set<string> {
  let live = new Set(liveOut);
  for (let i = stmts.length - 1; i >= 0; i--) {
    live = backStmt(ctx, stmts[i]!, live, loops);
  }
  return live;
}

function backStmt(
  ctx: Ctx,
  s: IrStmt,
  liveOut: ReadonlySet<string>,
  loops: readonly LoopFrame[],
): Set<string> {
  switch (s.kind) {
    case "varDecl": {
      recordPoints(ctx, [s.init], liveOut, [s.localId], [], true, "varDecl");
      const live = new Set(liveOut);
      if (!ctx.boxed.has(s.localId)) live.delete(s.localId);
      if (s.init !== null) readsOf(s.init, live);
      return live;
    }
    case "assign": {
      // D2b: `x = await f()` is a ROOT position. It sat outside the slice as
      // SCOPE, not difficulty -- the same way `return await` did -- and the
      // liveness this call site hands over was already complete for it. The
      // `defs` kill is correct (the overwritten value is dead), and the
      // `boxedUse` entry beside it already keeps a boxed target's box pointer
      // live across a suspension sitting in the value.
      //
      // What the POSITION owes is that the target survive the park, and five
      // emitter routes write it (emit-stmts.ts:505): the module global (:510),
      // emitStrAccum (:520), the TDZ box (:526), the ordinary box (:535) and
      // the plain store (:538). Exactly ONE of them reads the target AFTER the
      // park -- emitStrAccum, which emits the right operand first and then
      // reads the accumulator back -- and what keeps that one correct is not
      // this liveness: `coroFrameLocals` puts every REFCOUNTED local in the
      // frame regardless of the live set, and an accumulator is a string. Two
      // rules written for different reasons hold it up between them, so it is
      // guarded by VALUE and not by this argument -- stackless-values.test.ts,
      // wgc and wgc2.
      //
      // Measured on zapo-rest/app182 at bb781e94c: 40 `assign` statements
      // whose value suspends, in 34 functions, 25 of which are blocked by
      // nothing else. Route split A 3 / B 0 / C1 0 / C2 1 / C3 36.
      recordPoints(ctx, [s.value], liveOut, [s.localId], [s.localId], true, "assign");
      const live = new Set(liveOut);
      if (ctx.boxed.has(s.localId)) {
        // Writing a BOXED local is a USE of the box pointer, not a kill:
        // the store goes through the box, so the box has to still be there
        // when a suspension in `value` resumes.
        live.add(s.localId);
      } else {
        live.delete(s.localId);
      }
      readsOf(s.value, live);
      return live;
    }
    case "rethrow": {
      const live = new Set(liveOut);
      live.add(s.localId);
      return live;
    }
    case "exprStmt": {
      recordPoints(ctx, [s.expr], liveOut, [], [], true, "exprStmt");
      const live = new Set(liveOut);
      readsOf(s.expr, live);
      return live;
    }
    case "throw": {
      // A throw terminates this path, but an enclosing catch may resume, so
      // liveOut is kept rather than discarded (CONSERVATIVE).
      recordPoints(ctx, [s.value], liveOut, [], [], false, "throw");
      const live = new Set(liveOut);
      readsOf(s.value, live);
      return live;
    }
    case "return": {
      // Nothing after a return is reachable, so liveOut is discarded — but
      // every enclosing finally still runs on the way out, and what those
      // bodies read is live here.
      const live = new Set<string>();
      for (const f of ctx.finallys) for (const id of f) live.add(id);
      // D2a: `return await f()` is a ROOT position, and the cheapest
      // suspension point there is. The live set above is the proof -- nothing
      // after a return is reachable, so outside a try/finally it is EMPTY and
      // the frame carries nothing across the park. It sat outside D1 as scope,
      // not difficulty, and the census says it is the single largest blocker
      // in zapo-rest: 497 points, against 96 for every loop in the program.
      // A return INSIDE a plain try is now in the slice too -- 180 of the 211
      // functions the try half buys have one, so it is the dominant shape and
      // not an edge. Inside a try WITH a finally it stays blocked, and the
      // live set above is why that is not arbitrary: ctx.finallys makes the
      // crossed finally's reads live at the return, so the frame would have
      // to carry them across a park it has no exception cell for.
      recordPoints(ctx, [s.value], live, [], [], true, "return");
      if (s.value !== null) readsOf(s.value, live);
      return live;
    }
    case "block":
      return backStmts(ctx, s.body, liveOut, loops);
    case "if": {
      const thenLive = backStmts(ctx, s.then, liveOut, loops);
      const elseLive =
        s.else_ === null ? new Set(liveOut) : backStmts(ctx, s.else_, liveOut, loops);
      const live = union(thenLive, elseLive);
      recordPoints(ctx, [s.cond], live, [], [], true, "if");
      readsOf(s.cond, live);
      return live;
    }
    case "while":
    case "doWhile": {
      // Fixpoint: the body's live-in feeds the header, which feeds the body.
      // Monotone and only growing, so it terminates.
      let live = new Set(liveOut);
      for (;;) {
        const frame: LoopFrame = {
          labels: s.labels ?? [],
          breakLive: new Set(liveOut),
          continueLive: new Set(live),
        };
        const headerLive = new Set(live);
        readsOf(s.cond, headerLive);
        const bodyLive = quiet(ctx, () => backStmts(ctx, s.body, headerLive, [...loops, frame]));
        const next = union(union(live, bodyLive), headerLive);
        if (sameSet(next, live)) break;
        live = next;
      }
      // One more pass with the stable set, this time RECORDING points.
      const frame: LoopFrame = {
        labels: s.labels ?? [],
        breakLive: new Set(liveOut),
        continueLive: new Set(live),
      };
      const headerLive = new Set(live);
      recordPoints(ctx, [s.cond], headerLive, [], [], false, "doWhile");
      readsOf(s.cond, headerLive);
      ctx.loopDepth++;
      backStmts(ctx, s.body, headerLive, [...loops, frame]);
      ctx.loopDepth--;
      return union(live, headerLive);
    }
    case "for": {
      let live = new Set(liveOut);
      for (;;) {
        const frame: LoopFrame = {
          labels: s.labels ?? [],
          breakLive: new Set(liveOut),
          continueLive: new Set(live),
        };
        let headerLive = new Set(live);
        if (s.cond !== null) readsOf(s.cond, headerLive);
        const afterUpdate = quiet(ctx, () =>
          s.update === null ? headerLive : backStmt(ctx, s.update, headerLive, [...loops, frame]),
        );
        const bodyLive = quiet(ctx, () => backStmts(ctx, s.body, afterUpdate, [...loops, frame]));
        headerLive = union(headerLive, bodyLive);
        const next = union(live, headerLive);
        if (sameSet(next, live)) break;
        live = next;
      }
      const frame: LoopFrame = {
        labels: s.labels ?? [],
        breakLive: new Set(liveOut),
        continueLive: new Set(live),
      };
      const headerLive = new Set(live);
      if (s.cond !== null) {
        recordPoints(ctx, [s.cond], headerLive, [], [], false, "for");
        readsOf(s.cond, headerLive);
      }
      const afterUpdate =
        s.update === null ? headerLive : backStmt(ctx, s.update, headerLive, [...loops, frame]);
      ctx.loopDepth++;
      backStmts(ctx, s.body, afterUpdate, [...loops, frame]);
      ctx.loopDepth--;
      let out = union(live, headerLive);
      if (s.init !== null) out = backStmt(ctx, s.init, out, loops);
      return out;
    }
    case "forOf": {
      let live = new Set(liveOut);
      for (;;) {
        const frame: LoopFrame = {
          labels: s.labels ?? [],
          breakLive: new Set(liveOut),
          continueLive: new Set(live),
        };
        // The binding is rebound by the header on every pass, so it is dead
        // on the back-edge: propagating it would make it live across every
        // suspension in the body.
        const bodyOut = new Set(live);
        if (!ctx.boxed.has(s.localId)) bodyOut.delete(s.localId);
        ctx.forOfDepth++;
        const bodyLive = quiet(ctx, () => backStmts(ctx, s.body, bodyOut, [...loops, frame]));
        ctx.forOfDepth--;
        const next = union(live, bodyLive);
        if (sameSet(next, live)) break;
        live = next;
      }
      const frame: LoopFrame = {
        labels: s.labels ?? [],
        breakLive: new Set(liveOut),
        continueLive: new Set(live),
      };
      const bodyOut = new Set(live);
      if (!ctx.boxed.has(s.localId)) bodyOut.delete(s.localId);
      ctx.forOfDepth++;
      ctx.loopDepth++;
      backStmts(ctx, s.body, bodyOut, [...loops, frame]);
      ctx.loopDepth--;
      ctx.forOfDepth--;
      // The loop binding is defined by the header on every pass, so it is
      // not live ACROSS the iterable's own evaluation.
      const out = new Set(live);
      if (!ctx.boxed.has(s.localId)) out.delete(s.localId);
      recordPoints(ctx, [s.iterable], out, [s.localId], [], false, "forOf");
      readsOf(s.iterable, out);
      return out;
    }
    case "switch": {
      // CONSERVATIVE: fallthrough means a case body can reach any later
      // body, so each body is evaluated against the union of liveOut and
      // every body's live-in, iterated to a fixpoint.
      let live = new Set(liveOut);
      for (;;) {
        const frame: LoopFrame = {
          labels: s.labels ?? [],
          breakLive: new Set(liveOut),
          continueLive: new Set(live),
        };
        let next = new Set(liveOut);
        for (const c of s.cases) {
          const bodyLive = quiet(ctx, () => backStmts(ctx, c.body, new Set(live), [...loops, frame]));
          next = union(next, bodyLive);
          if (c.test !== null) readsOf(c.test, next);
        }
        if (sameSet(next, live)) break;
        live = union(live, next);
      }
      const frame: LoopFrame = {
        labels: s.labels ?? [],
        breakLive: new Set(liveOut),
        continueLive: new Set(live),
      };
      for (const c of s.cases) {
        backStmts(ctx, c.body, new Set(live), [...loops, frame]);
        if (c.test !== null) recordPoints(ctx, [c.test], live, [], [], true, "switch");
      }
      recordPoints(ctx, [s.disc], live, [], [], true, "switch");
      const out = new Set(live);
      for (const c of s.cases) if (c.test !== null) readsOf(c.test, out);
      readsOf(s.disc, out);
      return out;
    }
    case "break":
    case "continue": {
      // Control leaves for the loop's exit (break) or header (continue), so
      // the live set THERE — not liveOut — is what holds here.
      const target =
        s.label === undefined
          ? loops[loops.length - 1]
          : [...loops].reverse().find((f) => f.labels.includes(s.label!));
      // A jump with no frame cannot happen in validated IR; staying with
      // liveOut is the conservative answer if it ever does.
      if (target === undefined) return new Set(liveOut);
      return new Set(s.kind === "break" ? target.breakLive : target.continueLive);
    }
    case "tryCatch": {
      // An exception can be raised at ANY point in tryBody, so whatever the
      // handler needs on entry is live throughout the try. Compute the
      // handlers first and seed the try body's walk with their live-ins.
      // The finally body itself is walked with the OUTER finally stack: a
      // jump out of a finally is refused by the frontend (SC1090), so it
      // only ever completes normally or by throwing.
      // The finally body is walked under finallyBodyDepth, not outside it.
      //
      // THIS IS NOW THE ONLY SITE THAT RAISES IT. The counter used to be
      // raised here AND around the try/catch bodies of a try that owns a
      // finally, and one label covered both -- which made the two shapes
      // indistinguishable and the pieces that serve them unbuyable
      // separately. A point in a GUARDED try/catch resumes with an exception
      // possibly pending, which the fat frame answers; a point INSIDE the
      // body additionally lands in a block the emitter writes THREE times
      // (normal, exception, pending-return), so one IR node becomes three
      // emitted sites. Only the second is still refused.
      //
      // The guarded site is DELETED rather than kept as a second counter.
      // There is no second condition for a later widening to forget.
      let afterFinally: Set<string>;
      if (s.finallyBody === null) {
        afterFinally = new Set(liveOut);
      } else {
        ctx.finallyBodyDepth++;
        try {
          afterFinally = backStmts(ctx, s.finallyBody, liveOut, loops);
        } finally {
          ctx.finallyBodyDepth--;
        }
      }
      if (s.finallyBody !== null) ctx.finallys.push(afterFinally);
      ctx.tryDepth++;
      // A try that HAS a finally also blocks its try/catch bodies: unwinding
      // out of them runs the finally with the exception still pending.
      try {
        // A point in the catch body raises into the finally (if any) and then
        // outward, never into this catch: its handler is the finally alone.
        const catchBody = s.catchBody;
        let catchLive = new Set<string>();
        if (catchBody !== null) {
          const h = s.finallyBody === null ? new Set<string>() : afterFinally;
          catchLive = withHandler(ctx, h, () => backStmts(ctx, catchBody, afterFinally, loops));
        }
        if (s.catchLocalId !== null && !ctx.boxed.has(s.catchLocalId)) {
          catchLive.delete(s.catchLocalId);
        }
        // A point in the try body raises into the catch (if any), and into the
        // finally (if any) on its way out: both are its handlers.
        const tryHandler = new Set<string>();
        if (catchBody !== null) for (const id of catchLive) tryHandler.add(id);
        if (s.finallyBody !== null) for (const id of afterFinally) tryHandler.add(id);
        const tryLive = withHandler(ctx, tryHandler, () =>
          backStmts(ctx, s.tryBody, union(afterFinally, catchLive), loops),
        );
        return union(tryLive, catchLive);
      } finally {
        ctx.tryDepth--;
        if (s.finallyBody !== null) ctx.finallys.pop();
      }
    }
    case "arraySet":
    case "bytesSet": {
      recordPoints(ctx, [s.arr, s.index, s.value], liveOut, [], [], true, "bytesSet");
      const live = new Set(liveOut);
      readsOf(s.arr, live);
      readsOf(s.index, live);
      readsOf(s.value, live);
      return live;
    }
    case "arrayClear": {
      recordPoints(ctx, [s.arr, s.index], liveOut, [], [], false, "arrayClear");
      const live = new Set(liveOut);
      readsOf(s.arr, live);
      readsOf(s.index, live);
      return live;
    }
    case "ordNote": {
      const live = new Set(liveOut);
      readsOf(s.obj, live);
      return live;
    }
    case "fieldSet":
    case "recordSet": {
      recordPoints(ctx, [s.obj, s.value], liveOut, [], [], true, "recordSet");
      const live = new Set(liveOut);
      readsOf(s.obj, live);
      readsOf(s.value, live);
      return live;
    }
    case "recordKeySet": {
      recordPoints(ctx, [s.obj, s.key, s.value], liveOut, [], [], false, "recordKeySet");
      const live = new Set(liveOut);
      readsOf(s.obj, live);
      readsOf(s.key, live);
      readsOf(s.value, live);
      return live;
    }
    case "recordKeyDelete": {
      recordPoints(ctx, [s.obj, s.key], liveOut, [], [], false, "recordKeyDelete");
      const live = new Set(liveOut);
      readsOf(s.obj, live);
      readsOf(s.key, live);
      return live;
    }
    case "runtimeFence":
      return new Set(liveOut);
    default: {
      // A new IrStmt arm must not silently under-report liveness, which is
      // the use-after-free direction. Fail loudly instead.
      const never: never = s;
      throw new Error(
        `liveness: unhandled IrStmt kind ${String((never as { kind: string }).kind)}`,
      );
    }
  }
}

/** Liveness at every suspension point of one function. Null when the
 * function has no suspension point — there is no frame to size. */
export function suspensionLiveness(fn: IrFunction): FnLiveness | null {
  const boxed = new Set(fn.locals.filter((l) => l.boxed === true).map((l) => l.id));
  const ctx: Ctx = {
    boxed,
    points: [],
    recording: true,
    finallys: [],
    handlers: [],
    forOfDepth: 0,
    loopDepth: 0,
    tryDepth: 0,
    finallyBodyDepth: 0,
    rootOk: false,
    stmtKind: "?",
  };
  backStmts(ctx, fn.body, new Set<string>(), []);
  if (ctx.points.length === 0) return null;
  const frameLocals = new Set<string>();
  for (const p of ctx.points) for (const id of p.live) frameLocals.add(id);
  const maxEnclosingForOf = ctx.points.reduce((m, p) => Math.max(m, p.enclosingForOf), 0);
  return { fnName: fn.name, points: ctx.points, frameLocals, maxEnclosingForOf };
}

/* ── the D1 slice's eligibility rule ─────────────────────────────────── */

export interface StacklessPlan {
  fnName: string;
  /** One per suspension point, in the order the emitter will number them:
   * state 0 is the entry, so point i resumes at state i+1. */
  points: SuspensionPoint[];
  /** Locals the frame must carry across a suspension. Everything else stays
   * an ordinary C local in the resume function — it cannot be live across a
   * park, so a reload would have nothing to reload. */
  frameLocals: ReadonlySet<string>;
}

/** Whether this function can be lowered to a stackless state machine by the
 * D1 slice, and the frame it would need.
 *
 * THE HYBRID IS PER FUNCTION, NOT PER SITE. One non-D1 suspension and the
 * whole function stays on a fiber: a frame that is half state machine and
 * half native stack is neither, and the per-function choice is free because
 * call sites only ever see the spawn wrapper's `ScrPromise *`.
 *
 * The exclusions beyond D1 are scope, not difficulty: generators need the
 * second machine and module initialisers carry the evaluation-promise
 * cache. A LIFTED body is in: its closure environment is one frame field,
 * and the capture bindings re-derive from it on every resume because the
 * prologue that reads `sc_env->caps[i]` runs before the state dispatch. */
/** Does this body hold a suspender the stackless lane cannot lower?
 *
 * Node-kind suspensions are judged per point by `straightLine`. libCall
 * suspenders are not points at all -- they are ordinary-looking calls -- so
 * they are checked here, against the same authoritative list the emitter is
 * bound to. Without this a function containing `async.hop` is admitted on
 * the evidence of the points it DOES have, and then emits a fiber call into
 * a frame that has no fiber. */
function hasFiberOnlySuspender(fn: IrFunction): boolean {
  let found = false;
  const walk = (v: unknown): void => {
    if (found || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const x of v) walk(x);
      return;
    }
    const rec = v as Record<string, unknown>;
    if (rec["kind"] === "libCall" && typeof rec["fn"] === "string") {
      const fnName = rec["fn"];
      if ((SUSPENDING_LIB_CALLS as readonly string[]).includes(fnName)
          && !STACKLESS_LOWERABLE_LIB_CALLS.has(fnName)) {
        found = true;
        return;
      }
    }
    for (const k in rec) {
      if (k === "loc" || k === "type") continue;
      walk(rec[k]);
    }
  };
  walk(fn.body);
  return found;
}

/** The rule's census (SCRIPTC_PARK_KEEP_STAT=1), written to stderr by coroPlans. */
export const parkKeepLog: string[] = [];

export function stacklessPlan(fn: IrFunction, holdsPending?: (t: IrType) => boolean): StacklessPlan | null {
  /* A SYNCHRONOUS GENERATOR IS IN, and the two gates it used to die at were
   * not saying what they appeared to say.
   *
   * `fn.async !== true` caught it FIRST, one line above the generator gate --
   * so the comment about generators needing "the second machine" explained a
   * line that never fired for a synchronous one. Measured on the 244-dump
   * corpus when this was written: 24 of the 47 functions blocked only by a
   * generator cause are synchronous, so more than half the cost of the
   * exclusion was charged to a gate with no stated reason at all.
   *
   * An ASYNC generator stays out, and the reason stated here until
   * 2026-10-10 was DEAD. It read: "its yield calls scr_await_hop inside
   * scr_agen_yield_settle, and the hop is the one suspender this lane
   * declares it cannot lower. Those belong to the hop front, not to this
   * one." Both halves are false, and the second was false even when it was
   * written:
   *
   *   - `async.hop` is on STACKLESS_LOWERABLE_LIB_CALL_LIST (ir/suspends.ts)
   *     and lowers on both backends. There is no hop front left to defer to.
   *   - The hop inside `scr_agen_yield_settle` was never an IR node. An
   *     `async.hop` libCall is minted only by the AWAIT desugar
   *     (frontend/lowering/lower-exprs.ts); the yield lowering mints none.
   *     So `hasFiberOnlySuspender` below could not have seen it even while
   *     the hop WAS fiber-only, and this gate was never redundant with it.
   *
   * THE REAL MECHANISM IS THAT THE FRAME-BACKED GENERATOR PROTOCOL HAS NO
   * ASYNC HALF. Four pieces are missing, each in the runtime and none of
   * them a label (`packages/runtime/src/scr_async.c`, RE-READ 2026-10-11).
   * EVERY LINE ANCHOR BELOW WAS RELOCATED BY SYMBOL NAME, not carried
   * forward. The previous set had drifted by a uniform +44, and one
   * pointer was 3,494 lines out: `scr_gen_is_async` was cited at :1601,
   * which is a line of the FORWARD DECLARATION's comment, not the
   * definition. Cite the SYMBOL; treat the number as perishable and
   * re-derive it:
   *
   *   1. NO SETTLE THUNK ON A FRAME-BACKED HANDLE. `scr_gen_of_coro(base,
   *      drop)` (:5560, declared scr_coro.h:364) takes no `settle`, so
   *      `g->settle` stays NULL -- and `scr_gen_is_async` IS "settle is
   *      non-NULL" (:5123). A converted async generator would be classified
   *      SYNCHRONOUS by the runtime's own discriminator.
   *   2. NO CONSUMER DRIVER. `scr_gen_resume` / `_return` / `_throw` each
   *      branch on `backing == SCR_GEN_BACKED_FRAME` (:5776, :5800, :5821, :5850, :5870).
   *      `scr_agen_next` (:5355), `scr_agen_return` (:5362),
   *      `scr_agen_throw` (:5388) and the three `_native` variants
   *      (:5287, :5299, :5325) have NO such branch: all reach
   *      `scr_agen_switch_in` (:5186), whose first statement is
   *      `ScrFiber *f = g->fiber` and whose fourth writes `f->return_to`.
   *      `g->fiber` is NULL on every frame-backed handle (:5567). A null
   *      store, not a diagnostic.
   *   3. THE STEP ANSWERS THREE OUTCOMES AND AN ASYNC GENERATOR NEEDS FOUR.
   *      `scr_gen_coro_step` (:5667) reads the flags after `base->resume`
   *      and branches YIELDED / else-DONE (:5747). An async body can PARK ON
   *      AN AWAIT between yields and return with neither flag set -- which
   *      that code reads as "completed, no exception" and would report
   *      `{done:true}` while the body is still parked. The fiber twin has
   *      the fourth arm explicitly (:5206..5211). A synchronous generator cannot
   *      await, which is why the three arms are correct for the shape that
   *      ships and wrong for this one.
   *   4. THE YIELD ARMS SETTLE NOTHING AND TAKE NO HOP. `scr_gen_coro_yield_*`
   *      (:5600..5611) write OUT and set SCR_CORO_YIELDED. The async
   *      semantics live in `scr_agen_yield_settle` (:5435): `scr_await_hop()`
   *      and then `g->settle(g, p)` on the in-flight request promise, or
   *      `scr_agen_sink_schedule` for a native consumer. The HOP IS NOT
   *      DECORATION -- it is one microtask turn that JS's AsyncGeneratorYield
   *      takes and that the synchronous yield deliberately does not charge
   *      (emit-gen-coro.ts's header), so a stackless async yield would be a
   *      TICK divergence against node, observable in output ORDER.
   *
   * WHY THE GATE IS AT FUNCTION LEVEL AND CANNOT MOVE TO THE POINT LEVEL.
   * An `async function*` need not contain a `yield`. Measured 2026-10-10 on
   * `async function* empty() { await Promise.resolve(); return; }`: the plan
   * built for it holds `points=[awaitExpr]` and no `yieldExpr` at all, while
   * the yielding twin holds `[yieldExpr,awaitExpr]`. A point-kind list is
   * structurally unable to see the first one.
   *
   * THE ENFORCEMENT IS NOT THIS LINE. Both backends refuse independently of
   * it: the C emitter throws a named error if an async generator reaches the
   * plan map (backend/emission/emitter.ts), and the LLVM backend refuses
   * every generator at `coroRefusalReason` (backend/llvm/coro.ts). Measured
   * by deleting THIS line and building: the C lane threw that error for both
   * shapes above, and the LLVM census printed `refuse <fn> generator`. So the
   * line is policy; it is not the only thing standing between an async
   * generator and a wrong answer.
   *
   * REACH ON THIS RIG'S POPULATION IS ZERO, stated so nobody reads app182's
   * unchanged coverage as evidence either way: all three of app182's
   * remaining generator-family functions are ASYNC (two yieldExpr, one
   * agenResume), so this gate admits none of them. The clause is measurably
   * inapplicable here, not unmeasured, and its adjudicator is the generator
   * lane parity rather than a coverage delta. */
  const syncGenerator = fn.generator !== undefined && fn.async !== true;
  if (fn.async !== true && !syncGenerator) return null;
  if (hasFiberOnlySuspender(fn)) return null;
  // A boxed PARAM used to be refused here. The stated reason -- "both the raw
  // name and the box would have to be frame state" -- was not the mechanism.
  // The frame slot for a boxed local is ALREADY `ScrBox *`; the raw value only
  // had to live anywhere at all because the BODY built the box. Building it in
  // the spawn wrapper instead (emitCoroSpawns) removes the raw value from the
  // frame entirely, costs no field, and makes "built exactly once" structural.
  // Measured on zapo-rest/app182 before the change: 133 carriers, 109 of them
  // blocked by nothing else -- the largest single blocker on the ladder, and
  // the one absent from it for as long as the ladder listed only POINT-level
  // blockers. A boxed LOCAL was always fine; only the entry path differed,
  // which is why 62 of the 133 carriers already held boxed non-param locals
  // that converted correctly.
  const r = suspensionLiveness(fn);
  // A BODY WITH NO SUSPENSION POINT AT ALL CONVERTS, and it is the largest
  // row of the coverage frontier rather than a corner: 184 of the 188
  // functions app182 still spawned on a fiber are `async` methods with a
  // synchronous body, implementing an async interface (65 of them lifted
  // closures). Nothing excluded them -- there was simply nothing to lower,
  // and `suspensionLiveness` says so by returning null.
  //
  // THE NULL HERE MEANS EXACTLY ONE THING, which is why it can be read as a
  // verdict rather than an absence. `suspensionLiveness` has a single
  // `return null`, taken when `ctx.points.length === 0`; every other way a
  // body can be unlowerable is a LATER gate in this function or an earlier
  // one above. So reaching this line with null is "this async function never
  // suspends", not "the analysis gave up".
  //
  // WHAT IT BUYS, and it is the fiber rather than the frame. These functions
  // were paying `scr_async_spawn` in full -- a ScrFiber calloc, an argpack
  // malloc/free, `scr_stack_acquire()`, TWO `scr_switch` context switches and
  // the current-fiber/exception-cell/ALS restores on the way back -- to run a
  // body that cannot suspend. The empty plan drops all of it for a
  // `scr_coro_alloc` + `scr_coro_spawn`, which calls the resume function
  // straight through on the caller's stack.
  //
  // THE FRAME IS NOT EMPTY, and saying so is the correction to the obvious
  // reading. `coroFrameLocals` carries every parameter unconditionally (the
  // resume function has no parameters of its own) plus every refcounted or
  // boxed local, so a zero-POINT plan still gets a frame -- it is the
  // argpack this lowering replaces, not an added cost.
  //
  // INV-2 IS UNCHANGED AND IS WHY THE TIMING MATCHES. `scr_coro_spawn` runs
  // the body synchronously and a body with no suspension runs to completion,
  // so the promise is settled by the time the spawn wrapper returns --
  // exactly when the fiber switch settled it. A throw is turned into a
  // REJECTION by scr_coro_resume_entry, which checks the ambient cell while
  // the frame's context is still installed, so an async function that throws
  // before its first await still returns a rejected promise instead of
  // throwing at its caller.
  if (r === null) return { fnName: fn.name, points: [], frameLocals: new Set<string>() };
  if (!r.points.every((p) => p.straightLine)) return null;
  /* A COLLECTION THAT HOLDS REFERENCES TO PENDING WORK IS NOT RELEASED AT A PARK. An array of promises, a record carrying a closure, a map of
   * them: the pending computations keep every element alive, so releasing the container early frees almost nothing and decrements each
   * element to a non-zero count, which buffers it as a cycle candidate and starts a collection pass over a graph that cannot yet be
   * freed. MEASURED on an await micro (1000 deferred promises held in two arrays, awaited together): releasing them at the park added
   * 80 passes and 7M Ir (2.6%); the fiber lane held them to scope exit and never paid it. Uniquely owned data (strings, scalars, arrays
   * of union boxes, byte buffers) frees outright and still releases, and so does any single object, record, union, promise or closure local: that is one
   * decrement, and keeping a settled promise would keep its payload alive to scope exit. (Measured on the zapo redis build: applying the rule to every
   * record or union that merely contains a callback would have kept 545 locals; the collections alone are the churn.) The kept locals keep their frame slot, exactly as before the
   * release existed. */
  if (holdsPending !== undefined) {
    const holders = fn.locals.filter((l) => !l.name.startsWith("%") && l.boxed !== true && holdsPending(l.type)).map((l) => l.id);
    if (process.env["SCRIPTC_PARK_KEEP_STAT"] === "1") {
      // A census of the rule for a real build: what it keeps until scope exit, and which array locals still release at a park.
      for (const l of fn.locals) {
        if (l.name.startsWith("%") || l.boxed === true) continue;
        if (holders.includes(l.id)) parkKeepLog.push(`KEPT\t${fn.name}\t${l.name}\t${typeKey(l.type)}`);
        else if (l.type.kind === "array" && r.points.some((p) => p.keepAtPark !== undefined)) parkKeepLog.push(`RELEASED-ARRAY\t${fn.name}\t${l.name}\t${typeKey(l.type)}`);
      }
    }
    if (holders.length > 0) {
      for (const pt of r.points) {
        if (pt.keepAtPark === undefined) continue;
        const k = new Set(pt.keepAtPark);
        for (const id of holders) k.add(id);
        pt.keepAtPark = k;
      }
    }
  }
  return { fnName: fn.name, points: r.points, frameLocals: r.frameLocals };
}

/** THE FRAME SLOTS THAT CARRY NOTHING, by local id.
 *
 * `coroFrameLocals` gives every refcounted local a slot whether or not it is live across a suspension, because a
 * resume re-enters the function with its C locals NULLed and an owned local missing from the frame leaked its whole
 * graph. Since a park releases and NULLs every owned local the plan marks dead across it (SuspensionPoint.keepAtPark,
 * emitted by coroReleaseDead / emitCoroReleaseDead), the value spilled into such a slot at that park is always NULL, and
 * the reload only writes NULL back over a C local that the re-entry has just initialised to NULL. The slot is dead
 * weight: 8 bytes per local per frame, 650 KB of the redis bench's peak, paid by every in-flight call.
 *
 * A local qualifies when ALL of these hold:
 *  - it is refcounted, not boxed, not a capture, not a parameter (the first entry reads the argument back out of the
 *    frame) and not one of the lowering's hidden `%` locals (the park does not release those);
 *  - it is in no point's live set (otherwise it is a real slot);
 *  - EVERY suspension point of the function is an `await` carrying keepAtPark. A yield, a runtime-call suspension, a
 *    union await or a `for await` park releases nothing, so the value reaches the slot unchanged and the slot is the
 *    only owner across the wait. One such point anywhere keeps all slots of the function.
 * A function with no point at all never parks, so none of its slots is ever read.
 *
 * SCRIPTC_FRAME_ELIDE=off turns it off; =force skips the every-point rule and exists only as the positive control
 * (a function the rule rejects must then leak, which shows the rule is what keeps it clean). */
export function coroElidedLocals(fn: IrFunction, plan: StacklessPlan): ReadonlySet<string> {
  const mode = process.env["SCRIPTC_FRAME_ELIDE"];
  if (mode === "off") return NO_ELIDED;
  if (mode !== "force" && !plan.points.every((p) => p.keepAtPark !== undefined)) return NO_ELIDED;
  const keep = new Set<string>(plan.frameLocals);
  for (const p of fn.params) keep.add(p.localId);
  for (const c of fn.captures ?? []) keep.add(c.localId);
  for (const p of plan.points) if (p.keepAtPark !== undefined) for (const id of p.keepAtPark) keep.add(id);
  let out: Set<string> | null = null;
  for (const l of fn.locals) {
    if (l.boxed === true || !isRefCounted(l.type) || l.name.startsWith("%") || keep.has(l.id)) continue;
    (out ??= new Set<string>()).add(l.id);
  }
  return out ?? NO_ELIDED;
}
const NO_ELIDED: ReadonlySet<string> = new Set<string>();

/** WHY a function is not given a stackless plan (null when it is, or when it never suspends), for the fiber-lane census. Mirrors the gates of
 * `stacklessPlan` in order; the blockers of a non-straight-line point name the statement position that refused it. */
export function stacklessRefusal(fn: IrFunction): string | null {
  const syncGenerator = fn.generator !== undefined && fn.async !== true;
  if (fn.async !== true && !syncGenerator) return "not-async";
  if (hasFiberOnlySuspender(fn)) return "fiber-only-suspender";
  const r = suspensionLiveness(fn);
  if (r === null) return null;
  const bad = r.points.filter((p) => !p.straightLine);
  if (bad.length === 0) return null;
  return "not-straight-line:" + [...new Set(bad.map((p) => `${p.kind}[${p.blockers.join("|") || "?"}]`))].join(",");
}
