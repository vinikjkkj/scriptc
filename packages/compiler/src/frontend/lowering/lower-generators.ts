/* Generator lowering: yield / yield* expressions, the consumer surface
 * (.next/.return/.throw → genResume), and the for-of-over-generator
 * desugar. The design: a generator body is an ordinary
 * compiled function on a fiber created suspended; the consumer resumes it
 * synchronously and every resume answers the interned IteratorResult
 * record genResultRecord builds — one shape per channel pair, shared with
 * mapType's IteratorResult alias mapping so unannotated `const r =
 * g.next()` binds and reads flow. */
import * as ts from "../ts7/adapter.js";
import type { Lowerer } from "./lowerer.js";
import { BOOL, CAUGHT, DYN, F64, canDynCheckTo, IrExpr, IrStmt, IrType, SrcLoc, STRING, UNDEFINED_T, VOID, isUnitType, typeEquals } from "../../ir/nodes.js";
import { locOf } from "../program.js";
import { genResultRecord, typeKey } from "../types.js";
import { forOfVarTarget } from "./lower-stmts.js";
import { lowerTpOptions, timerDelayArg } from "./lower-builtins.js";
import { unitOnlyUnion } from "../types.js";

type GenType = IrType & { kind: "generator" };
/** Either generator flavour, for the helpers that only read the three
 * CHANNELS (the result record and the per-element extraction are the same
 * question for both — what differs is only how a resume is delivered). */
type AnyGenType = IrType & { kind: "generator" | "asyncGenerator" };

/** The interned IteratorResult record of a generator type (never null for
 * a MAPPED generator — mapType required it to intern). */
function resultRecordOf(L: Lowerer, genT: AnyGenType): IrType & { kind: "record" } {
  const rec = genResultRecord(genT.yieldT, genT.retT, L.shapes, L.unions);
  if (!rec) throw new Error("lowerer bug: mapped generator without a result record");
  return rec;
}

/** The undefined value coerced into a yield/return channel — `yield;`,
 * `.return()`'s absent argument evaluated as a value. Null when the
 * channel cannot hold undefined. */
function channelUndefined(L: Lowerer, channel: IrType, loc: SrcLoc): IrExpr | null {
  if (channel.kind === "dyn") {
    return {
      kind: "dynFrom",
      value: { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc },
      type: DYN,
      loc,
    };
  }
  if (channel.kind === "union") return L.wrappedUndefined(channel, loc);
  return null;
}

/** `yield e` / `yield;` — only inside a generator body the signature
 * collection accepted (L.ctx.generator carries the channels). `yield*`
 * lowers in STATEMENT position only (lowerYieldStarStatement — the value
 * of a delegation needs the whole forwarding loop in expression position,
 * which has no lowering yet). */
export function lowerYield(L: Lowerer, expr: ts.YieldExpression): IrExpr {
  const loc = locOf(expr);
  const gen = L.ctx.generator;
  if (!gen) {
    // A yield in a body this compiler did not lower as a generator (an
    // async generator's, a comptime callback's) — the blanket fence.
    L.unsupported("SC1071", expr);
  }
  if (expr.asteriskToken) {
    L.unsupported(
      "SC1071",
      expr,
      "the value of 'yield*' (statement-position delegation compiles: 'yield* inner();' — bind the delegate's return value through its .next() protocol instead)",
    );
  }

  let value: IrExpr;
  if (expr.expression) {
    value = L.lowerExprExpecting(expr.expression, gen.yieldT);
  } else {
    const u = channelUndefined(L, gen.yieldT, loc);
    if (!u) {
      L.unsupported(
        "SC1071",
        expr,
        `a bare 'yield;' on a '${L.fmt(gen.yieldT)}' yield channel (it would yield undefined — yield a value)`,
      );
    }
    value = u;
  }
  // An undefined next-channel means the resumed value is always undefined:
  // the expression is void (statement position; the checker types reads of
  // it undefined, whose uses fence downstream).
  const type = gen.nextT.kind === "undefinedT" ? VOID : gen.nextT;
  // An ASYNC generator body carries the flag on the node: the emitters
  // pick the yield helper from it, so neither backend can fall back to
  // the synchronous one by forgetting to consult the enclosing function.
  const isAsyncGen = L.ctx.isAsync === true;
  if (isAsyncGen) {
    // JS's AsyncGeneratorYield awaits its operand: one microtask turn before the request promise settles. That turn is an EXPLICIT
    // `async.hop` here (operand evaluated into a local, hop, then the yield), so every lane takes it the same way -- the fiber lane through
    // its hop libCall, the stackless lane as an ordinary suspension point -- and the runtime's yield arm no longer takes it itself.
    const tmp = L.declareHiddenLocal("%ayield", value.type);
    const ref: IrExpr = { kind: "varRef", localId: tmp.id, type: value.type, loc };
    return {
      kind: "seqExpr",
      stmts: [
        { kind: "varDecl", localId: tmp.id, init: value, loc },
        { kind: "exprStmt", expr: { kind: "libCall", fn: "async.hop", args: [], type: VOID, loc }, loc },
      ],
      result: { kind: "yieldExpr", value: ref, async: true as const, type, loc },
      type,
      loc,
    };
  }
  return { kind: "yieldExpr", value, type, loc };
}

/** True when this call's VALUE is consumed by an `await` right here —
 * `await g.next()`, and the parenthesized/asserted spellings of it. A
 * resume that is awaited in place cannot be the first half of an
 * overlapping pair written in one statement. */
function awaitedInPlace(call: ts.CallExpression): boolean {
  let n: ts.Node = call;
  let p: ts.Node | undefined = n.parent;
  while (
    p !== undefined &&
    (ts.isParenthesizedExpression(p) || ts.isAsExpression(p) || ts.isNonNullExpression(p) ||
      ts.isSatisfiesExpression(p))
  ) {
    n = p;
    p = p.parent;
  }
  return p !== undefined && ts.isAwaitExpression(p) && p.expression === n;
}

/** `g.next(v)` / `g.return(v)` / `g.throw(e)` on a generator-typed
 * receiver → genResume, and the SAME call on an async-generator-typed
 * receiver → agenResume, whose result is a `promise<IteratorResult>`
 * rather than the record itself. The two share every argument rule: the
 * channels are normalized identically (one genChannels), so a spelling
 * that is legal on one flavour is legal on the other and the only
 * difference is the delivery. Null when this is not that call (the
 * dispatch chain moves on). */
export function lowerGenMethodCall(
  L: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (L.chainBlocked(access, call)) return null;
  const name = access.name.text;
  if (name !== "next" && name !== "return" && name !== "throw") return null;
  const recvKind = L.mapTypeOf(L.typeOf(access.expression))?.kind;
  if (recvKind !== "generator" && recvKind !== "asyncGenerator") return null;
  if (call.arguments.some(ts.isSpreadElement)) {
    L.unsupported("SC1090", call, "spread arguments");
  }
  const loc = locOf(call);
  const gen = L.lowerExpr(access.expression);
  if (gen.type.kind !== "generator" && gen.type.kind !== "asyncGenerator") return null;
  const genT: AnyGenType = gen.type;
  const isAsync = genT.kind === "asyncGenerator";
  const recT = resultRecordOf(L, genT);
  const argNode = call.arguments[0];
  let arg: IrExpr | null = null;
  if (name === "next") {
    if (argNode === undefined) {
      if (genT.nextT.kind !== "undefinedT" && genT.nextT.kind !== "dyn") {
        L.unsupported(
          "SC1071",
          call,
          `a valueless .next() on a '${L.fmt(genT.nextT)}' next channel (it would deliver undefined into a typed yield — pass .next(value))`,
        );
      }
      arg = null; // the runtime sends undefined
    } else if (genT.nextT.kind === "undefinedT") {
      // `.next(undefined)` on a valueless channel: the literal is a no-op;
      // anything effectful has no evaluate-then-drop slot here.
      const lowered = L.lowerExpr(argNode);
      if (lowered.kind !== "unitLit") {
        L.unsupported(
          "SC1071",
          call,
          ".next(value) on a generator that never reads resumed values (call .next() with no argument)",
        );
      }
      arg = null;
    } else {
      arg = L.lowerExprExpecting(argNode, genT.nextT);
    }
  } else if (name === "return") {
    if (argNode === undefined) {
      arg = null; // undefined done-value
    } else if (genT.retT.kind === "void") {
      L.unsupported(
        "SC1071",
        call,
        ".return(value) on a generator whose return type carries no value (call .return() with no argument)",
      );
    } else {
      arg = L.lowerExprExpecting(argNode, genT.retT);
    }
  } else {
    if (argNode === undefined) {
      L.unsupported(
        "SC1071",
        call,
        ".throw() with no argument (Node would throw undefined into the generator — pass the error)",
      );
    }
    arg = L.lowerExpr(argNode);
    if (arg.type.kind === "void" || arg.type.kind === "dyn" || arg.type.kind === "caught" || isUnitType(arg.type)) {
      L.unsupported(
        "SC1090",
        argNode,
        `.throw() of a '${L.fmt(arg.type)}' value (throw numbers, strings, booleans, or Error instances)`,
      );
    }
  }
  if (isAsync) {
    // A manual resume of an async generator OUTSIDE an async body has
    // nowhere to park: the promise it answers could only be dropped, and
    // dropping it drops the fiber's completion (and its rejection). The
    // for-await desugar carries the same gate.
    if (!L.ctx.isAsync) {
      L.unsupported(
        "SC1090",
        call,
        `.${name}() on an async generator outside an async function (the resume answers a promise that must be awaited)`,
      );
    }
    // THE SEQUENCING GATE, and the reason this surface can be open at all.
    // JS async generators keep a QUEUE of pending requests: `const a =
    // g.next(); const b = g.next()` is legal and answers in order. The
    // runtime has no such queue (scr_async.c, the SEQUENTIAL CONSUMERS
    // note) — a second request arriving while one is in flight would
    // overwrite the pending promise and drop a settlement, and
    // scr_agen_arm aborts rather than let that happen. Until the queue
    // exists, the resume must be CONSUMED where it is produced: only
    // `await g.next()` compiles, so the spelling that makes the overlap
    // easy to write cannot be written. That does not make the overlap
    // unreachable — two async functions can each await a resume of the
    // same generator concurrently, and the runtime's abort is still the
    // backstop there — but it is a compile-time answer to the shape a
    // program actually reaches for, and it is a refusal rather than a
    // wrong answer.
    if (!awaitedInPlace(call)) {
      L.unsupported(
        "SC1071",
        call,
        `an async generator resume that is not awaited in place (write 'await ${access.getText()}(...)'; the runtime keeps no request queue, so a resume whose promise is held rather than consumed could overlap the next one)`,
      );
    }
    return { kind: "agenResume", mode: name, gen, arg, type: { kind: "promise", inner: recT }, loc };
  }
  return { kind: "genResume", mode: name, gen, arg, type: recT, loc };
}

/** Extraction of a suspended resume's yield value out of the result
 * record's V slot, typed back to the yield channel: V IS the channel for
 * dyn (and for a union channel already equal to V); a non-union channel
 * narrows to its arm (sound by construction — done was just tested
 * false, so the slot holds a yield-channel value); a union channel
 * re-tags through the retag helper with the non-channel arms marked
 * trappable (the same proved-away contract, proved here by the desugar's
 * own done test). Null when no extraction exists. */
function extractYieldValue(
  L: Lowerer,
  genT: AnyGenType,
  valueT: IrType,
  read: IrExpr,
  loc: SrcLoc,
): IrExpr | null {
  const yt = genT.yieldT;
  if (valueT.kind === "dyn") return read; // the dyn channel: V IS the value
  if (valueT.kind !== "union") return null;
  if (typeEquals(valueT, yt)) return read;
  if (yt.kind !== "union") {
    const tag = L.armTag(valueT.unionId, yt);
    if (tag < 0) return null;
    return { kind: "unionNarrow", unionId: valueT.unionId, tag, value: read, type: yt, loc };
  }
  const vDef = L.unions.get(valueT.unionId);
  if (!vDef) return null;
  const trappable = new Set<number>();
  vDef.arms.forEach((arm, i) => {
    if (L.armTag(yt.unionId, arm) < 0) trappable.add(i);
  });
  const helper = L.unionRetagHelper(valueT.unionId, yt.unionId, loc, trappable);
  if (!helper) return null;
  return { kind: "call", callee: helper, args: [read], type: yt, loc };
}

/** The generator types a program must carry a DONE VALUE through. `Generator<number>` is `Generator<number, any, any>`: its
 * done value is an `any`, which has no static form and cannot ride the typed value slot of the result record (a union of the
 * yield arms and undefined). A generator body that `return`s a value under such a declared type needs the slot to be dyn, and
 * so does every value that can flow with it. What can flow together is exactly the same declared generator type, so the gate
 * is the set of declared types (`G:<type text>`) plus the `IteratorResult<Y, any>` spelling of each (`R:<Y text>`); a
 * generator type outside the set, and any program with no such body, maps exactly as it did before.
 *
 * Syntactic scan, iterative (it runs before the compiler's depth guard): only files whose text says `yield` are walked,
 * and only annotated declarations count (an unannotated generator infers a concrete TReturn). The checker resolves the
 * annotation, so an alias of Generator<..., any> is seen through. */
export function scanGenGate(L: Lowerer, files: readonly ts.SourceFile[]): Set<string> {
  const keys = new Set<string>();
  const ANYISH = ts.TypeFlags.Any | ts.TypeFlags.Unknown;
  const NAMES = new Set(["Generator", "AsyncGenerator", "IterableIterator", "AsyncIterableIterator", "AsyncIterator"]);
  const isFnLike = (n: ts.Node): boolean =>
    ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isArrowFunction(n) || ts.isMethodDeclaration(n) ||
    ts.isGetAccessorDeclaration(n) || ts.isSetAccessorDeclaration(n) || ts.isConstructorDeclaration(n);
  const bodyReturnsValue = (body: ts.Node): boolean => {
    const stack: ts.Node[] = [body];
    while (stack.length > 0) {
      const n = stack.pop()!;
      if (ts.isReturnStatement(n) && n.expression !== undefined) return true;
      n.forEachChild((c) => {
        if (!isFnLike(c) && !ts.isClassDeclaration(c) && !ts.isClassExpression(c)) stack.push(c);
      });
    }
    return false;
  };
  for (const sf of files) {
    const text = sf.text;
    if (text === undefined || !text.includes("yield") || !text.includes("return")) continue;
    const stack: ts.Node[] = [sf];
    while (stack.length > 0) {
      const n = stack.pop()!;
      if (
        (ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isMethodDeclaration(n)) &&
        n.asteriskToken !== undefined && n.body !== undefined && n.type !== undefined && bodyReturnsValue(n.body)
      ) {
        const t = L.checker.getTypeAtLocation(n.type);
        const name = t.getSymbol()?.name;
        if (name !== undefined && NAMES.has(name)) {
          const args = L.checker.getTypeArguments(t as ts.TypeReference);
          const ret = args[1];
          if (ret !== undefined && (ret.flags & ANYISH) !== 0 && args[0] !== undefined) {
            // The spellings of the same iterator protocol a gated generator is assignable to share its runtime handle, so they
            // gate with it (an `IterableIterator<number>` slot holding the generator must see the same representation).
            const text = L.checker.typeToString(t);
            const suffix = text.slice(text.indexOf("<"));
            const family = name === "Generator" || name === "IterableIterator"
              ? ["Generator", "IterableIterator"]
              : ["AsyncGenerator", "AsyncIterableIterator", "AsyncIterator"];
            const nextText = args[2] === undefined ? "" : L.checker.typeToString(args[2]);
            for (const nm of family) {
              keys.add(`G:${nm}${suffix}`);
              // The checker elides trailing type arguments equal to the lib's defaults (`IterableIterator<number>`).
              if (nextText === "any") {
                keys.add(`G:${nm}<${L.checker.typeToString(args[0])}>`);
                keys.add(`G:${nm}<${L.checker.typeToString(args[0])}, any>`);
              }
            }
            keys.add(`G:${text}`);
            keys.add(`R:${L.checker.typeToString(args[0])}`);
          }
        }
      }
      n.forEachChild((c) => { stack.push(c); });
    }
  }
  return keys;
}

/** A CLASS ITERABLE whose protocol method is a generator: the receiver declares (or inherits) `[Symbol.iterator]()`
 * (`async` false) or `[Symbol.asyncIterator]()` (`async` true) taking no parameters and answering a Generator /
 * AsyncGenerator, whether the method is itself a generator method or returns a generator object. The loop drives the
 * generator the method answers, which is exactly what JS does (GetIterator calls the method once, then steps the
 * result). Null when the class has no such method; callers keep their other arms. */
export interface GenIterableInfo {
  className: string;
  genT: AnyGenType;
}
export function genIterableOf(L: Lowerer, t: IrType, async: boolean): GenIterableInfo | null {
  if (t.kind !== "object") return null;
  const info = L.classes.get(t.className);
  if (!info) return null;
  const found = L.findMethodOn(info, async ? "sym:asyncIterator" : "sym:iterator");
  if (!found || found.sig.params.length !== 0) return null;
  const ret = found.sig.ret;
  if (ret.kind !== (async ? "asyncGenerator" : "generator")) return null;
  return { className: t.className, genT: ret };
}

/** `recv[Symbol.iterator]()` / `recv[Symbol.asyncIterator]()` as an ordinary (possibly virtual) method call. */
export function genIterableOpenCall(L: Lowerer, gi: GenIterableInfo, recv: IrExpr, async: boolean, loc: SrcLoc): IrExpr {
  return L.accessorCall(gi.className, async ? "sym:asyncIterator" : "sym:iterator", recv, [], gi.genT, loc);
}

/** `[...bag]` / `f(...bag)` over a generator-method class iterable: the eager drain. An interned
 * `%iter.drain.<n>(recv)` lifted function opens the generator and steps it to completion into a fresh element array
 * (a generator that never finishes loops forever, exactly Node). `elemT` is the DESTINATION element (the yield type,
 * or a union that has it as an arm). Null when the value is not such an iterable or the element does not coerce. */
export function genIterableDrainCall(L: Lowerer, src: IrExpr, loc: SrcLoc, elemT?: IrType): IrExpr | null {
  const gi = genIterableOf(L, src.type, false);
  if (!gi) return null;
  const recvT: IrType = { kind: "object", className: gi.className };
  return drainOver(L, gi.genT as GenType, recvT, `gen:${gi.className}`, (r) => genIterableOpenCall(L, gi, r, false, loc), src, loc, elemT);
}

/** `[...g()]` / `f(...g())` over a synchronous Generator VALUE: the same eager drain, stepping the generator itself to
 * completion into a fresh element array. Null when the value is not a generator or the element does not coerce. */
export function genValueDrainCall(L: Lowerer, src: IrExpr, loc: SrcLoc, elemT?: IrType): IrExpr | null {
  if (src.type.kind !== "generator") return null;
  return drainOver(L, src.type, src.type, `genval:${typeKey(src.type)}`, (r) => r, src, loc, elemT);
}

function drainOver(
  L: Lowerer,
  genT: GenType,
  recvT: IrType,
  keyPrefix: string,
  open: (recv: IrExpr) => IrExpr,
  src: IrExpr,
  loc: SrcLoc,
  elemT: IrType | undefined,
): IrExpr | null {
  if (genT.yieldT.kind === "void") return null;
  if (genT.nextT.kind !== "undefinedT" && genT.nextT.kind !== "dyn") return null;
  const outElem = elemT ?? genT.yieldT;
  // Over a dyn yield channel (a gated generator) a typed destination takes each element through the checked unbox.
  const unbox = genT.yieldT.kind === "dyn" && outElem.kind !== "dyn" && canDynCheckTo(outElem, (id) => L.shapes.get(id), (id) => L.unions.get(id));
  if (!unbox && !typeEquals(outElem, genT.yieldT)) {
    if (outElem.kind !== "union" || L.armTag(outElem.unionId, genT.yieldT) < 0) return null;
  }
  const outT: IrType = { kind: "array", elem: outElem };
  const recT = resultRecordOf(L, genT);
  const valueT = L.shapes.get(recT.shapeId)!.fields.find((f) => f.name === "value")!.type;
  const key = `${keyPrefix}:${typeKey(outElem)}`;
  let name = L.iterDrainHelpers.get(key);
  if (!name) {
    const gRef: IrExpr = { kind: "varRef", localId: "g.0", type: genT, loc };
    const outRef: IrExpr = { kind: "varRef", localId: "out.0", type: outT, loc };
    const resRef: IrExpr = { kind: "varRef", localId: "res.0", type: recT, loc };
    const valueRead: IrExpr = { kind: "recordGet", obj: resRef, shapeId: recT.shapeId, field: "value", type: valueT, loc };
    const extracted = extractYieldValue(L, genT, valueT, valueRead, loc);
    if (!extracted) return null;
    name = `%iter.drain.${L.iterDrainHelpers.size}`;
    L.iterDrainHelpers.set(key, name);
    L.liftedFns.push({
      name,
      params: [{ localId: "r.0", name: "r", type: recvT }],
      returnType: outT,
      locals: [
        { id: "r.0", name: "r", type: recvT, mutable: false },
        { id: "g.0", name: "g", type: genT, mutable: false },
        { id: "out.0", name: "out", type: outT, mutable: false },
        { id: "res.0", name: "res", type: recT, mutable: true },
      ],
      body: [
        { kind: "varDecl", localId: "out.0", init: { kind: "arrayLit", elems: [], type: outT, loc }, loc },
        {
          kind: "varDecl",
          localId: "g.0",
          init: open({ kind: "varRef", localId: "r.0", type: recvT, loc }),
          loc,
        },
        {
          kind: "while",
          cond: { kind: "boolLit", value: true, type: BOOL, loc },
          body: [
            { kind: "varDecl", localId: "res.0", init: { kind: "genResume", mode: "next", gen: gRef, arg: null, type: recT, loc }, loc },
            {
              kind: "if",
              cond: { kind: "recordGet", obj: resRef, shapeId: recT.shapeId, field: "done", type: BOOL, loc },
              then: [{ kind: "return", value: outRef, loc }],
              else_: null,
              loc,
            },
            {
              kind: "exprStmt",
              expr: {
                kind: "arrIntrinsic",
                method: "push",
                receiver: outRef,
                args: [unbox ? ({ kind: "dynCheck", value: extracted, type: outElem, loc } as IrExpr) : L.coerceToExpected(extracted, outElem)],
                type: F64,
                loc,
              },
              loc,
            },
          ],
          loc,
        },
        {
          kind: "throw",
          value: { kind: "strLit", value: "scriptc: internal error: iterator drain fell through", type: STRING, loc },
          loc,
        },
      ],
      loc,
    });
  }
  return { kind: "call", callee: name, args: [src], type: outT, loc };
}

/** The type a for-of / for-await loop variable takes and the initializer that fills it. Over a dyn yield channel (a gated
 * generator: every value is boxed) the variable keeps the TYPE THE SOURCE GAVE IT, and the element crosses back with a
 * checked unbox; a type the checked unbox cannot reach keeps the dyn variable, whose uses refuse as they did for any dyn. */
function elementBinding(L: Lowerer, name: ts.Node, yieldT: IrType, extracted: IrExpr, loc: SrcLoc): { type: IrType; init: IrExpr } {
  if (yieldT.kind !== "dyn") return { type: yieldT, init: extracted };
  const want = L.mapTypeOf(L.typeOf(name));
  if (want === null || want === undefined || want.kind === "dyn" || want.kind === "void") return { type: yieldT, init: extracted };
  if (!canDynCheckTo(want, (id) => L.shapes.get(id), (id) => L.unions.get(id))) return { type: yieldT, init: extracted };
  return { type: want, init: { kind: "dynCheck", value: extracted, type: want, loc } };
}

/** `for (const x of gen)` — the desugared drive:
 *
 *   { const %gof = <iterable>; let %gdone = false;
 *     while (true) {
 *       const %gr = %gof.next();            // genResume
 *       if (%gr.done) { %gdone = true; break; }
 *       const x = <extract %gr.value>;
 *       <body>
 *     }
 *     if (!%gdone) %gof.return();           // IteratorClose
 *   }
 *
 * `break` exits the while and lands on the close check (probed: break
 * closes the generator — finallys run, the return value is discarded);
 * `continue` stays in the loop; exhaustion skips the close. A consumer
 * `return`/`throw` abandoning the loop does NOT close (numbered
 * divergence — the desugar cannot ride a finally, whose regions reject
 * the loop's own break). */
export function lowerForOfGenerator(
  L: Lowerer,
  stmt: ts.ForOfStatement,
  iterable: IrExpr & { type: GenType },
  labels?: string[],
): IrStmt {
  if (!ts.isVariableDeclarationList(stmt.initializer)) {
    L.unsupported(
      "SC1090",
      stmt.initializer,
      "for-of over a pre-declared variable (declare the loop variable in the loop: for (const x of ...))",
    );
  }
  const list = stmt.initializer;
  if ((list.flags & ts.NodeFlags.Using) !== 0) {
    L.unsupported("SC1090", list, "'using' declarations (dispose-at-scope-exit semantics)");
  }
  const isLet = (list.flags & ts.NodeFlags.Let) !== 0;
  const decl = list.declarations[0]!;
  if (!ts.isIdentifier(decl.name)) L.unsupported("SC1031", decl.name);
  const genT = iterable.type;
  if (genT.yieldT.kind === "void") {
    L.unsupported(
      "SC1090",
      stmt.expression,
      "for-of over a generator that never yields (its element type is never)",
    );
  }
  if (genT.nextT.kind !== "undefinedT" && genT.nextT.kind !== "dyn") {
    L.unsupported(
      "SC1090",
      stmt.expression,
      `for-of over a generator whose yields expect .next(value) ('${L.fmt(genT.nextT)}' — drive it with .next() calls instead)`,
    );
  }
  const loc = locOf(stmt);
  const recT = resultRecordOf(L, genT);
  const shape = L.shapes.get(recT.shapeId)!;
  const valueT = shape.fields.find((f) => f.name === "value")!.type;
  L.scopes.push(new Map());
  try {
    const g = L.declareHiddenLocal("%gof", genT);
    const done = L.declareHiddenLocal("%gdone", BOOL);
    done.mutable = true;
    const r = L.declareHiddenLocal("%gres", recT);
    const gRef = (): IrExpr => ({ kind: "varRef", localId: g.id, type: genT, loc });
    const rRef = (): IrExpr => ({ kind: "varRef", localId: r.id, type: recT, loc });
    const valueRead: IrExpr = { kind: "recordGet", obj: rRef(), shapeId: recT.shapeId, field: "value", type: valueT, loc };
    const extracted = extractYieldValue(L, genT, valueT, valueRead, loc);
    if (!extracted) {
      L.unsupported(
        "SC1090",
        stmt.expression,
        `for-of over a generator yielding '${L.fmt(genT.yieldT)}' (no per-element extraction exists — drive it with .next() and narrow r.value)`,
      );
    }
    // `for (var x of gen)`: the mechanics stay on a hidden per-iteration
    // local; the body opens by assigning into the hoisted var binding.
    const varTarget = forOfVarTarget(L, decl);
    const elem = varTarget ? { type: genT.yieldT, init: extracted } : elementBinding(L, decl.name, genT.yieldT, extracted, loc);
    const x = varTarget
      ? L.declareHiddenLocal("%vof", genT.yieldT)
      : L.declareLocal(decl.name, decl.name.text, elem.type, isLet);
    const xRef: IrExpr = { kind: "varRef", localId: x.id, type: elem.type, loc };
    const head: IrStmt[] = [
      {
        kind: "varDecl",
        localId: r.id,
        init: { kind: "genResume", mode: "next", gen: gRef(), arg: null, type: recT, loc },
        loc,
      },
      {
        kind: "if",
        cond: {
          kind: "recordGet",
          obj: rRef(),
          shapeId: recT.shapeId,
          field: "done",
          type: BOOL,
          loc,
        },
        then: [
          { kind: "assign", localId: done.id, value: { kind: "boolLit", value: true, type: BOOL, loc }, loc },
          { kind: "break", loc },
        ],
        else_: null,
        loc,
      },
      { kind: "varDecl", localId: x.id, init: elem.init, loc },
      ...(varTarget
        ? [{ kind: "assign", localId: varTarget.id, value: L.coerceInto(decl.name, xRef, varTarget.type), loc } satisfies IrStmt]
        : []),
    ];
    // tryFinally outermost, loop inside — see the note on the for-await
    // twin: an unlabeled jump binds to the loop and never sees the
    // finally; a labeled one refuses instead of miscompiling.
    const wrap = !hasEscapingLabeledJump(stmt.statement);
    const body = wrap
      ? L.inCtl("tryFinally", () => L.inCtl("loop", () => L.lowerScopedBlock(stmt.statement), labels))
      : L.inCtl("loop", () => L.lowerScopedBlock(stmt.statement), labels);
    // IteratorClose: EVERY abrupt completion closes the generator, so the
    // finallys run; the .return() result record is dropped. It used to sit
    // after the loop, which covered `break` and exhaustion but not a
    // `return` or a `throw` from the loop body — those left the generator
    // suspended and its finally blocks unrun, and a dropped suspended
    // generator is deliberately ABANDONED by scr_gen_release (Node's GC
    // does not run finallys either), so the cleanup was lost silently.
    // Node runs it: see tests/corpus/5933-async-generators-abandon.ts.
    const close: IrStmt = {
      kind: "if",
      cond: {
        kind: "unary",
        op: "!",
        operand: { kind: "varRef", localId: done.id, type: BOOL, loc },
        type: BOOL,
        loc,
      },
      then: [
        {
          kind: "exprStmt",
          expr: { kind: "genResume", mode: "return", gen: gRef(), arg: null, type: recT, loc },
          loc,
        },
      ],
      else_: null,
      loc,
    };
    const loop: IrStmt = {
      kind: "while",
      cond: { kind: "boolLit", value: true, type: BOOL, loc },
      body: [...head, ...body],
      ...(labels && { labels }),
      loc,
    };
    return {
      kind: "block",
      body: [
        { kind: "varDecl", localId: g.id, init: iterable, loc },
        { kind: "varDecl", localId: done.id, init: { kind: "boolLit", value: false, type: BOOL, loc }, loc },
        wrap
          ? { kind: "tryCatch", tryBody: [loop], catchBody: null, catchLocalId: null, finallyBody: [close], loc }
          : loop,
        ...(wrap ? [] : [close]),
      ],
      loc,
    };
  } finally {
    L.scopes.pop();
  }
}



/** Does this loop body contain a `break lbl` / `continue lbl` whose label is
 * NOT declared inside the body — i.e. a jump that leaves the loop?
 *
 * It decides which IteratorClose shape the two generator for-loops below
 * emit, and it exists because the correct shape cannot serve this one case.
 * Closing on EVERY abrupt completion means wrapping the loop in a
 * try/finally, and `break`/`continue` crossing a finally is rejected
 * outright (only `return` has the backend's pending-action plumbing). An
 * unlabeled jump binds to the loop itself and never sees the finally, so
 * the wrap is free for it; an ESCAPING LABELED jump would newly refuse
 * programs that compile today — tests/corpus/2019-generators-loops.ts is
 * exactly that shape, `continue outer` / `break outer` from inside a nested
 * for-of over a generator.
 *
 * So a body carrying one keeps the LEGACY shape: the close sits after the
 * loop and an escaping labeled jump skips it. That is a real divergence
 * from JS, which closes the inner iterator there too — but it is the
 * divergence this compiler already had, unchanged and now confined to one
 * spelling instead of applying to `return` and `throw` as well. Refusing
 * the shape instead would trade a rarely-observable divergence (it needs
 * the generator to have a `finally`) for a certain build failure.
 *
 * Function boundaries stop the walk: neither labels nor jumps cross one. */
export function hasEscapingLabeledJump(body: ts.Statement): boolean {
  let found = false;
  const walk = (n: ts.Node, bound: readonly string[]): void => {
    if (found) return;
    if (
      ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) ||
      ts.isArrowFunction(n) || ts.isMethodDeclaration(n) ||
      ts.isClassDeclaration(n) || ts.isClassExpression(n)
    ) {
      return;
    }
    let scope = bound;
    if (ts.isLabeledStatement(n)) scope = [...bound, n.label.text];
    if ((ts.isBreakStatement(n) || ts.isContinueStatement(n)) && n.label !== undefined) {
      if (!scope.includes(n.label.text)) {
        found = true;
        return;
      }
    }
    n.forEachChild((c) => walk(c, scope));
  };
  walk(body, []);
  return found;
}

/** `for await (const x of asyncGen())` — the desugared drive. Structurally
 * the synchronous lowerForOfGenerator above with one change per resume:
 * every `agenResume` answers a `promise<IteratorResult>` and is consumed
 * through an `awaitExpr`, so the loop parks the consuming fiber wherever
 * the synchronous form would have blocked on a stack switch.
 *
 *   { const %aof = <iterable>; let %adone = false;
 *     while (true) {
 *       const %ares = await %aof.next();      // agenResume + awaitExpr
 *       if (%ares.done) { %adone = true; break; }
 *       const x = <extract %ares.value>;
 *       <body>
 *     }
 *     if (!%adone) await %aof.return();       // IteratorClose
 *   }
 *
 * The IteratorClose is awaited too — the body's finally blocks are allowed
 * to await, so discarding the promise would let the loop continue past a
 * cleanup that had not finished. Both divergences the synchronous form
 * carries apply unchanged: a consumer `return`/`throw` abandoning the loop
 * does not close, and the close's own result record is dropped. */
export function lowerForAwaitAsyncGenerator(
  L: Lowerer,
  stmt: ts.ForOfStatement,
  iterable: IrExpr & { type: IrType & { kind: "asyncGenerator" } },
  labels?: string[],
): IrStmt {
  if (!L.ctx.isAsync) {
    L.unsupported("SC1090", stmt, "top-level 'for await' (await outside async functions)");
  }
  if (!ts.isVariableDeclarationList(stmt.initializer)) {
    L.unsupported(
      "SC1090",
      stmt.initializer,
      "for-await over a pre-declared variable (declare the loop variable in the loop: for await (const x of ...))",
    );
  }
  const list = stmt.initializer;
  if ((list.flags & ts.NodeFlags.Using) !== 0) {
    L.unsupported("SC1090", list, "'using' declarations (dispose-at-scope-exit semantics)");
  }
  const isConst = (list.flags & ts.NodeFlags.Const) !== 0;
  const isLet = (list.flags & ts.NodeFlags.Let) !== 0;
  // `for await (var x of ...)`: the binding is per-await machinery here as
  // it is in the stream desugar; a hoisted shared slot has no user.
  if (!isConst && !isLet) L.unsupported("SC1030", list, "'var' loop bindings in 'for await' (use const)");
  const decl = list.declarations[0]!;
  if (!ts.isIdentifier(decl.name)) L.unsupported("SC1031", decl.name);
  const genT = iterable.type;
  if (genT.yieldT.kind === "void") {
    L.unsupported(
      "SC1090",
      stmt.expression,
      "for-await over an async generator that never yields (its element type is never)",
    );
  }
  if (genT.nextT.kind !== "undefinedT" && genT.nextT.kind !== "dyn") {
    L.unsupported(
      "SC1090",
      stmt.expression,
      `for-await over an async generator whose yields expect .next(value) ('${L.fmt(genT.nextT)}')`,
    );
  }
  const loc = locOf(stmt);
  const recT = resultRecordOf(L, genT);
  const promiseT: IrType = { kind: "promise", inner: recT };
  const shape = L.shapes.get(recT.shapeId)!;
  const valueT = shape.fields.find((f) => f.name === "value")!.type;
  L.scopes.push(new Map());
  try {
    const g = L.declareHiddenLocal("%aof", genT);
    const done = L.declareHiddenLocal("%adone", BOOL);
    done.mutable = true;
    const r = L.declareHiddenLocal("%ares", recT);
    const gRef = (): IrExpr => ({ kind: "varRef", localId: g.id, type: genT, loc });
    const rRef = (): IrExpr => ({ kind: "varRef", localId: r.id, type: recT, loc });
    const valueRead: IrExpr = { kind: "recordGet", obj: rRef(), shapeId: recT.shapeId, field: "value", type: valueT, loc };
    const extracted = extractYieldValue(L, genT, valueT, valueRead, loc);
    if (!extracted) {
      L.unsupported(
        "SC1090",
        stmt.expression,
        `for-await over an async generator yielding '${L.fmt(genT.yieldT)}' (no per-element extraction exists)`,
      );
    }
    const elem = elementBinding(L, decl.name, genT.yieldT, extracted, loc);
    const x = L.declareLocal(decl.name, decl.name.text, elem.type, isLet);
    const head: IrStmt[] = [
      {
        kind: "varDecl",
        localId: r.id,
        init: {
          kind: "awaitExpr",
          value: { kind: "agenResume", mode: "next", gen: gRef(), arg: null, type: promiseT, loc },
          type: recT,
          loc,
        },
        loc,
      },
      {
        kind: "if",
        cond: { kind: "recordGet", obj: rRef(), shapeId: recT.shapeId, field: "done", type: BOOL, loc },
        then: [
          { kind: "assign", localId: done.id, value: { kind: "boolLit", value: true, type: BOOL, loc }, loc },
          { kind: "break", loc },
        ],
        else_: null,
        loc,
      },
      { kind: "varDecl", localId: x.id, init: elem.init, loc },
    ];
    // The body lowers inside BOTH markers, tryFinally outermost: an
    // unlabeled break/continue binds to the loop marker and never sees the
    // finally, while a LABELED jump to an enclosing construct walks past
    // the loop, reaches the tryFinally and refuses (SC1090) instead of
    // compiling a jump the emitter has no pending-action path for.
    const wrap = !hasEscapingLabeledJump(stmt.statement);
    const body = wrap
      ? L.inCtl("tryFinally", () => L.inCtl("loop", () => L.lowerScopedBlock(stmt.statement), labels))
      : L.inCtl("loop", () => L.lowerScopedBlock(stmt.statement), labels);
    const close: IrStmt = {
      kind: "if",
      cond: {
        kind: "unary",
        op: "!",
        operand: { kind: "varRef", localId: done.id, type: BOOL, loc },
        type: BOOL,
        loc,
      },
      then: [
        {
          kind: "exprStmt",
          expr: {
            kind: "awaitExpr",
            value: { kind: "agenResume", mode: "return", gen: gRef(), arg: null, type: promiseT, loc },
            type: recT,
            loc,
          },
          loc,
        },
      ],
      else_: null,
      loc,
    };
    const loop: IrStmt = {
      kind: "while",
      cond: { kind: "boolLit", value: true, type: BOOL, loc },
      body: [...head, ...body],
      ...(labels && { labels }),
      loc,
    };
    return {
      kind: "block",
      body: [
        { kind: "varDecl", localId: g.id, init: iterable, loc },
        { kind: "varDecl", localId: done.id, init: { kind: "boolLit", value: false, type: BOOL, loc }, loc },
        // IteratorClose is the loop's FINALLY, not a statement after it:
        // JS closes the iterator on EVERY abrupt completion, so a `return`
        // or a `throw` from the body has to run the generator's cleanup
        // exactly as `break` does. Sitting after the loop it ran on break
        // and on exhaustion only, and a consumer that returned mid-stream
        // silently skipped the generator's finally blocks. See
        // hasEscapingLabeledJump for the one body shape that keeps the old
        // placement, and why.
        wrap
          ? { kind: "tryCatch", tryBody: [loop], catchBody: null, catchLocalId: null, finallyBody: [close], loc }
          : loop,
        ...(wrap ? [] : [close]),
      ],
      loc,
    };
  } finally {
    L.scopes.pop();
  }
}
/** Hops a SYNC generator delegate's step costs inside an async generator (CreateAsyncFromSyncIterator: the value's own await, then the outer
 * await of the wrapper's promise). Calibrated against Node by corpus row 25095's tick interleave. */
const SYNC_DELEGATE_STEP_HOPS = 2;

/** `for await (const x of source)` over `AsyncIterable<T> | Iterable<U>` (IR: the union iterableSourceArms names). GetIterator's choice happens at run
 * time, on the arm: an async generator is driven as in lowerForAwaitAsyncGenerator; an array or a sync generator goes through what
 * CreateAsyncFromSyncIterator does, spelled out so that it costs the same microtask turns as Node's:
 *
 *   - a step is the sync next() followed by the await of its value and one more turn (the wrapper's own promise); a done step costs the same two;
 *   - a sync next() that throws surfaces one turn later, and a value that rejects first closes the sync iterator, then surfaces one turn later;
 *   - leaving early awaits the wrapper's return(): one turn for an array (its iterator has none), two for a generator (its value and the wrapper).
 *
 * A step that fails is not followed by return(), and an error from return() never replaces the one already being thrown. */
export function lowerForAwaitIterableSource(
  L: Lowerer,
  stmt: ts.ForOfStatement,
  source: IrExpr & { type: IrType & { kind: "union" } },
  arms: { array: number; gen: number; agen: number },
  labels?: string[],
): IrStmt {
  if (!L.ctx.isAsync) {
    L.unsupported("SC1090", stmt, "top-level 'for await' (await outside async functions)");
  }
  if (!ts.isVariableDeclarationList(stmt.initializer)) {
    L.unsupported(
      "SC1090",
      stmt.initializer,
      "for-await over a pre-declared variable (declare the loop variable in the loop: for await (const x of ...))",
    );
  }
  const list = stmt.initializer;
  if ((list.flags & ts.NodeFlags.Using) !== 0) {
    L.unsupported("SC1090", list, "'using' declarations (dispose-at-scope-exit semantics)");
  }
  const isConst = (list.flags & ts.NodeFlags.Const) !== 0;
  const isLet = (list.flags & ts.NodeFlags.Let) !== 0;
  if (!isConst && !isLet) L.unsupported("SC1030", list, "'var' loop bindings in 'for await' (use const)");
  const decl = list.declarations[0]!;
  if (!ts.isIdentifier(decl.name)) L.unsupported("SC1031", decl.name);
  const loc = locOf(stmt);
  const unionId = source.type.unionId;
  const def = L.unions.get(unionId)!;
  const arrT = def.arms[arms.array] as IrType & { kind: "array" };
  const genT = def.arms[arms.gen] as IrType & { kind: "generator" };
  const agenT = def.arms[arms.agen] as IrType & { kind: "asyncGenerator" };
  const syncRecT = resultRecordOf(L, genT);
  const asyncRecT = resultRecordOf(L, agenT);
  const valueTypeOf = (rec: IrType & { kind: "record" }): IrType => L.shapes.get(rec.shapeId)!.fields.find((f) => f.name === "value")!.type;
  const rawT = valueTypeOf(syncRecT);
  const valueT = valueTypeOf(asyncRecT);
  const elemT = agenT.yieldT;
  const thenables = genT.yieldT.kind === "promise" && elemT.kind !== "promise";
  L.scopes.push(new Map());
  try {
    const src = L.declareHiddenLocal("%fasrc", source.type);
    const done = L.declareHiddenLocal("%fadone", BOOL);
    done.mutable = true;
    const index = L.declareHiddenLocal("%faidx", F64);
    index.mutable = true;
    const raw = L.declareHiddenLocal("%faraw", rawT);
    raw.mutable = true;
    const val = L.declareHiddenLocal("%faval", valueT);
    val.mutable = true;
    const ref = (l: { id: string; type: IrType }): IrExpr => ({ kind: "varRef", localId: l.id, type: l.type, loc });
    const bool = (value: boolean): IrExpr => ({ kind: "boolLit", value, type: BOOL, loc });
    const isArm = (tag: number): IrExpr => ({ kind: "unionIsTag", unionId, tag, negated: false, value: ref(src), type: BOOL, loc });
    const armRef = (tag: number): IrExpr => ({ kind: "unionNarrow", unionId, tag, value: ref(src), type: def.arms[tag]!, loc });
    const not = (operand: IrExpr): IrExpr => ({ kind: "unary", op: "!", operand, type: BOOL, loc });
    const hop = (): IrStmt => ({ kind: "exprStmt", expr: { kind: "libCall", fn: "async.hop", args: [], type: VOID, loc }, loc });
    const set = (l: { id: string }, value: IrExpr): IrStmt => ({ kind: "assign", localId: l.id, value, loc });
    const when = (cond: IrExpr, then: IrStmt[], else_: IrStmt[] | null = null): IrStmt => ({ kind: "if", cond, then, else_, loc });
    const undefinedOf = (t: IrType): IrExpr => {
      const u = channelUndefined(L, t, loc);
      if (!u) throw new Error("lowerer bug: an iterator value slot without undefined");
      return u;
    };
    /** `try { body } catch (e) { before; throw e }` */
    const rethrowAfter = (body: IrStmt[], before: IrStmt[]): IrStmt => {
      const caught = L.declareHiddenLocal("%faerr", CAUGHT);
      return {
        kind: "tryCatch",
        tryBody: body,
        catchBody: [...before, { kind: "rethrow", localId: caught.id, loc }],
        catchLocalId: caught.id,
        finallyBody: null,
        loc,
      };
    };
    const resume = (mode: "next" | "return"): IrStmt[] => {
      const r = L.declareHiddenLocal("%fasync", syncRecT);
      const read = (field: string, type: IrType): IrExpr => ({ kind: "recordGet", obj: ref(r), shapeId: syncRecT.shapeId, field, type, loc });
      const call: IrStmt = { kind: "varDecl", localId: r.id, init: { kind: "genResume", mode, gen: armRef(arms.gen), arg: null, type: syncRecT, loc }, loc };
      if (mode === "return") return [call];
      return [call, when(not(read("done", BOOL)), [set(raw, read("value", rawT)), set(done, bool(false))])];
    };
    const asyncResume = (mode: "next" | "return"): { id: string; stmt: IrStmt } => {
      const r = L.declareHiddenLocal("%faasync", asyncRecT);
      const promiseT: IrType = { kind: "promise", inner: asyncRecT };
      return {
        id: r.id,
        stmt: {
          kind: "varDecl",
          localId: r.id,
          init: { kind: "awaitExpr", value: { kind: "agenResume", mode, gen: armRef(arms.agen), arg: null, type: promiseT, loc }, type: asyncRecT, loc },
          loc,
        },
      };
    };

    const step = asyncResume("next");
    const stepRead = (field: string, type: IrType): IrExpr => ({
      kind: "recordGet", obj: { kind: "varRef", localId: step.id, type: asyncRecT, loc }, shapeId: asyncRecT.shapeId, field, type, loc,
    });
    const asyncStep: IrStmt[] = [step.stmt, when(not(stepRead("done", BOOL)), [set(val, stepRead("value", valueT)), set(done, bool(false))])];

    const length: IrExpr = { kind: "arrIntrinsic", method: "length", receiver: armRef(arms.array), args: [], type: F64, loc };
    const element: IrExpr = { kind: "arrayGet", arr: armRef(arms.array), index: ref(index), type: arrT.elem, loc };
    const arrayStep: IrStmt[] = [
      when({ kind: "bin", op: "<", left: ref(index), right: length, type: BOOL, loc }, [
        set(raw, L.coerceInto(stmt.expression, element, rawT)),
        set(index, { kind: "bin", op: "+", left: ref(index), right: { kind: "numLit", value: 1, type: F64, loc }, type: F64, loc }),
        set(done, bool(false)),
      ]),
    ];

    const rawRead = extractYieldValue(L, genT, rawT, ref(raw), loc);
    if (!rawRead) L.unsupported("SC1090", stmt.expression, `for-await over a sync iterable of '${L.fmt(genT.yieldT)}' (no per-element extraction exists)`);
    const settle: IrStmt[] = thenables
      ? [
          rethrowAfter(
            [set(val, L.coerceInto(stmt.expression, { kind: "awaitExpr", value: rawRead, type: elemT, loc }, valueT))],
            [when(isArm(arms.gen), resume("return")), hop()],
          ),
          hop(),
        ]
      : [set(val, ref(raw)), hop(), hop()];
    // done stays true across the step: a step that throws, or a value that rejects, is never followed by return().
    const syncStep: IrStmt[] = [
      when(isArm(arms.array), arrayStep, [rethrowAfter(resume("next"), [hop()])]),
      when(ref(done), [hop(), hop()], [set(done, bool(true)), ...settle, set(done, bool(false))]),
    ];

    const valueRead = extractYieldValue(L, agenT, valueT, ref(val), loc);
    if (!valueRead) L.unsupported("SC1090", stmt.expression, `for-await over an iterable of '${L.fmt(elemT)}' (no per-element extraction exists)`);
    const elem = elementBinding(L, decl.name, elemT, valueRead, loc);
    const x = L.declareLocal(decl.name, decl.name.text, elem.type, isLet);
    const head: IrStmt[] = [
      set(done, bool(true)),
      when(isArm(arms.agen), asyncStep, syncStep),
      when(ref(done), [{ kind: "break", loc }]),
      { kind: "varDecl", localId: x.id, init: elem.init, loc },
    ];
    const wrap = !hasEscapingLabeledJump(stmt.statement);
    if (!wrap) L.unsupported("SC1090", stmt, "a labeled jump out of a 'for await' over 'AsyncIterable<T> | Iterable<T>' (the iterator would not be closed)");
    const body = L.inCtl("tryFinally", () => L.inCtl("loop", () => L.lowerScopedBlock(stmt.statement), labels));
    const close = (): IrStmt[] => {
      const back = asyncResume("return");
      return [
        // The hop is the await return() makes of its own argument before the generator's finally blocks run (AsyncGeneratorAwaitReturn).
        when(isArm(arms.agen), [hop(), back.stmt], [
          when(isArm(arms.array), [hop()], [rethrowAfter(resume("return"), [hop()]), hop(), hop()]),
        ]),
      ];
    };
    const swallowed = L.declareHiddenLocal("%faclose", CAUGHT);
    const thrown = L.declareHiddenLocal("%fathrown", CAUGHT);
    const loop: IrStmt = { kind: "while", cond: bool(true), body: [...head, ...body], ...(labels && { labels }), loc };
    return {
      kind: "block",
      body: [
        { kind: "varDecl", localId: src.id, init: source, loc },
        { kind: "varDecl", localId: done.id, init: bool(false), loc },
        { kind: "varDecl", localId: index.id, init: { kind: "numLit", value: 0, type: F64, loc }, loc },
        { kind: "varDecl", localId: raw.id, init: undefinedOf(rawT), loc },
        { kind: "varDecl", localId: val.id, init: undefinedOf(valueT), loc },
        {
          kind: "tryCatch",
          tryBody: [
            {
              kind: "tryCatch",
              tryBody: [loop],
              catchBody: [
                when(not(ref(done)), [
                  set(done, bool(true)),
                  { kind: "tryCatch", tryBody: close(), catchBody: [], catchLocalId: swallowed.id, finallyBody: null, loc },
                ]),
                { kind: "rethrow", localId: thrown.id, loc },
              ],
              catchLocalId: thrown.id,
              finallyBody: null,
              loc,
            },
          ],
          catchBody: null,
          catchLocalId: null,
          finallyBody: [when(not(ref(done)), close())],
          loc,
        },
      ],
      loc,
    };
  } finally {
    L.scopes.pop();
  }
}

/** Statement-position `yield* e;` — the forwarding loop:
 *
 *   { const %dele = <e>; let %dr = %dele.next();
 *     while (!%dr.done) { %dr = %dele.next(<yield %dr.value>); } }
 *
 * The inner yield value re-yields out of the OUTER generator (coerced
 * across the channels); the consumer's `.next(v)` argument forwards into
 * the delegate; the delegate's return value is this statement's dropped
 * result. Consumer `.return()`/`.throw()` while suspended here unwinds
 * the OUTER generator without forwarding to the delegate (numbered
 * divergence). Null when this is not a yield* statement. */
export function lowerYieldStarStatement(L: Lowerer, expr: ts.Expression): IrStmt | null {
  if (!ts.isYieldExpression(expr) || expr.asteriskToken === undefined) return null;
  const gen = L.ctx.generator;
  if (!gen) L.unsupported("SC1071", expr);
  // Delegation from an ASYNC generator: the forwarding loop below awaits each step of an ASYNC delegate (agenResume answers a promise) and
  // drives a SYNC generator delegate through genResume, as Node's CreateAsyncFromSyncIterator does; the re-yield is the async yield without the
  // operand-await hop `yield v` takes (the spec's yield* calls AsyncGeneratorYield directly).
  const outerAsync = L.ctx.isAsync === true;
  if (!expr.expression) L.unsupported("SC1071", expr, "'yield*' with no operand");
  const loc = locOf(expr);
  const delegate = L.lowerExpr(expr.expression);
  if (delegate.type.kind !== "generator" && !(outerAsync && delegate.type.kind === "asyncGenerator")) {
    L.unsupported(
      "SC1071",
      expr,
      `'yield*' over '${L.fmt(delegate.type)}' (only generator delegates have a lowering — spell out the loop for other iterables)`,
    );
  }
  const dT = delegate.type;
  const asyncDelegate = dT.kind === "asyncGenerator";
  if (dT.nextT.kind !== "undefinedT" && dT.nextT.kind !== "dyn") {
    // The delegate's first next() carries no value, and a typed next channel has no spelling for "undefined" there.
    L.unsupported("SC1071", expr, `'yield*' into a delegate with a '${L.fmt(dT.nextT)}' next channel (the first next() has no value to send; use an undefined or unknown next channel)`);
  }
  if (dT.nextT.kind !== "undefinedT" && dT.nextT.kind !== "dyn" && !typeEquals(dT.nextT, gen.nextT)) {
    L.unsupported(
      "SC1071",
      expr,
      `'yield*' into a '${L.fmt(dT.nextT)}' next channel from a '${gen.nextT.kind === "undefinedT" ? "undefined" : L.fmt(gen.nextT)}' one (the consumer's .next(v) cannot forward across these channels)`,
    );
  }
  const recT = resultRecordOf(L, dT);
  const shape = L.shapes.get(recT.shapeId)!;
  const valueT = shape.fields.find((f) => f.name === "value")!.type;
  L.scopes.push(new Map());
  try {
    const d = L.declareHiddenLocal("%dele", dT);
    const r = L.declareHiddenLocal("%dres", recT);
    r.mutable = true;
    const dRef = (): IrExpr => ({ kind: "varRef", localId: d.id, type: dT, loc });
    const rRef = (): IrExpr => ({ kind: "varRef", localId: r.id, type: recT, loc });
    const valueRead: IrExpr = { kind: "recordGet", obj: rRef(), shapeId: recT.shapeId, field: "value", type: valueT, loc };
    const inner = extractYieldValue(L, dT, valueT, valueRead, loc);
    if (!inner) {
      L.unsupported(
        "SC1071",
        expr,
        `'yield*' over a generator yielding '${L.fmt(dT.yieldT)}' (no per-element extraction exists)`,
      );
    }
    // The forwarding loop follows the spec's yield* (14.4.14) for the three completions the consumer can resume with:
    //   next(v)   -> the delegate's next(v)
    //   throw(e)  -> the delegate's throw(e): it may catch and keep yielding, or let it propagate out of this generator
    //   return(v) -> the delegate is closed (its finally blocks run, and a yield in one is re-yielded) before this
    //                generator completes
    // The throw arrives as an exception at the re-yield, caught and handed on; the return arrives as the unwind
    // sentinel that only finally blocks see, so the delegate's close sits in a finally.
    // The delegate is always a generator object here, and a generator has throw(), so the spec's "no throw method:
    // close it and raise a TypeError" branch cannot be reached.
    // One step of the delegate: an ASYNC delegate answers a promise that is awaited in place; a sync generator delegate inside an async one is
    // stepped synchronously and its step takes the ticks CreateAsyncFromSyncIterator charges (SYNC_DELEGATE_STEP_HOPS).
    const hopStmt = (): IrExpr => ({ kind: "libCall", fn: "async.hop", args: [], type: VOID, loc }); // a FRESH node per use: a node is a point's identity
    const resumeOf = (mode: "next" | "return" | "throw", arg: IrExpr | null): IrExpr => {
      if (asyncDelegate) {
        const p: IrExpr = { kind: "agenResume", mode, gen: dRef(), arg, type: { kind: "promise", inner: recT }, loc };
        return { kind: "awaitExpr", value: p, type: recT, loc };
      }
      const step: IrExpr = { kind: "genResume", mode, gen: dRef(), arg, type: recT, loc };
      if (!outerAsync) return step;
      let acc: IrExpr = step;
      for (let i = 0; i < SYNC_DELEGATE_STEP_HOPS; i++) {
        const t = L.declareHiddenLocal("%dstep", recT);
        acc = { kind: "seqExpr", stmts: [{ kind: "varDecl", localId: t.id, init: acc, loc }, { kind: "exprStmt", expr: hopStmt(), loc }], result: { kind: "varRef", localId: t.id, type: recT, loc }, type: recT, loc };
      }
      return acc;
    };
    const sendT: IrType = gen.nextT.kind === "undefinedT" ? VOID : gen.nextT;
    const needSend = dT.nextT.kind !== "undefinedT" && sendT.kind !== "void";
    const sendL = needSend ? L.declareHiddenLocal("%dsend", sendT) : null;
    if (sendL) sendL.mutable = true;
    const r2 = L.declareHiddenLocal("%dres2", recT);
    r2.mutable = true;
    const threw = L.declareHiddenLocal("%dthrew", BOOL);
    threw.mutable = true;
    const caught = L.declareHiddenLocal("e", CAUGHT);
    const r2Ref = (): IrExpr => ({ kind: "varRef", localId: r2.id, type: recT, loc });
    const doneOf = (ref: () => IrExpr): IrExpr => ({ kind: "recordGet", obj: ref(), shapeId: recT.shapeId, field: "done", type: BOOL, loc });
    const innerOf = (ref: () => IrExpr): IrExpr => {
      const read: IrExpr = { kind: "recordGet", obj: ref(), shapeId: recT.shapeId, field: "value", type: valueT, loc };
      return extractYieldValue(L, dT, valueT, read, loc)!;
    };
    // The re-yield: the delegate's value coerced into the outer yield channel; the resumed value (outer nextT) is
    // parked in %dsend and forwards into the delegate's next slot (or drops on an undefined channel).
    const reYieldStmt = (ref: () => IrExpr): IrStmt => {
      const innerV = innerOf(ref);
      const y: IrExpr = {
        kind: "yieldExpr",
        value: typeEquals(dT.yieldT, gen.yieldT) && typeEquals(innerV.type, gen.yieldT)
          ? innerV
          : L.coerceInto(expr.expression!, innerV, gen.yieldT),
        ...(outerAsync ? { async: true as const } : {}),
        type: sendT,
        loc,
      };
      return sendL
        ? { kind: "assign", localId: sendL.id, value: y, loc }
        : { kind: "exprStmt", expr: y, loc };
    };
    const sendArg = (): IrExpr | null => {
      if (!sendL) return null;
      const ref: IrExpr = { kind: "varRef", localId: sendL.id, type: sendT, loc };
      return dT.nextT.kind === "dyn" && sendT.kind !== "dyn" ? { kind: "dynFrom", value: ref, type: DYN, loc } : ref;
    };
    const resume = (mode: "next" | "return", arg: IrExpr | null): IrExpr => resumeOf(mode, arg);
    const delegLoop: IrStmt = {
      kind: "while",
      cond: { kind: "unary", op: "!", operand: doneOf(rRef), type: BOOL, loc },
      body: [
        { kind: "assign", localId: threw.id, value: { kind: "boolLit", value: false, type: BOOL, loc }, loc },
        {
          kind: "tryCatch",
          tryBody: [reYieldStmt(rRef)],
          catchBody: [
            {
              kind: "assign",
              localId: r.id,
              value: resumeOf("throw", { kind: "varRef", localId: caught.id, type: CAUGHT, loc }),
              loc,
            },
            { kind: "assign", localId: threw.id, value: { kind: "boolLit", value: true, type: BOOL, loc }, loc },
          ],
          catchLocalId: caught.id,
          finallyBody: null,
          loc,
        },
        {
          kind: "if",
          cond: { kind: "unary", op: "!", operand: { kind: "varRef", localId: threw.id, type: BOOL, loc }, type: BOOL, loc },
          then: [{ kind: "assign", localId: r.id, value: resume("next", sendArg()), loc }],
          else_: null,
          loc,
        },
      ],
      loc,
    };
    // Closing this generator while it is suspended here closes the delegate (return() forwarded). The close sits in a
    // finally: on normal completion the delegate is done and nothing runs; after a delegate that threw it is done too
    // and its return() answers done at once. A delegate that yields from its own finally is re-yielded.
    const closeDelegate: IrStmt = {
      kind: "if",
      cond: { kind: "unary", op: "!", operand: doneOf(rRef), type: BOOL, loc },
      then: [
        { kind: "varDecl", localId: r2.id, init: resume("return", null), loc },
        {
          kind: "while",
          cond: { kind: "unary", op: "!", operand: doneOf(r2Ref), type: BOOL, loc },
          body: [
            reYieldStmt(r2Ref),
            { kind: "assign", localId: r2.id, value: resume("next", sendArg()), loc },
          ],
          loc,
        },
      ],
      else_: null,
      loc,
    };
    return {
      kind: "block",
      body: [
        { kind: "varDecl", localId: d.id, init: delegate, loc },
        {
          kind: "varDecl",
          localId: r.id,
          init: resume("next", null),
          loc,
        },
        // The hidden locals the loop assigns are DECLARED here, in the scope that releases them: an assigned-only local
        // is never released, and a forwarded dyn string (the consumer's .next("SENT")) leaked with it.
        ...(sendL ? [{ kind: "varDecl", localId: sendL.id, init: null, loc } satisfies IrStmt] : []),
        { kind: "tryCatch", tryBody: [delegLoop], catchBody: null, catchLocalId: null, finallyBody: [closeDelegate], loc },
      ],
      loc,
    };
  } finally {
    L.scopes.pop();
  }
}

/** `tp.setInterval(delay, value, options)` (node:timers/promises) as the
 * iterable of a `for await`: the call expression when the callee is the
 * module's setInterval (a namespace member or a named import), else null. */
export function timersPromisesIntervalCallOf(L: Lowerer, expr: ts.Expression): ts.CallExpression | null {
  let e: ts.Expression = expr;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  if (!ts.isCallExpression(e)) return null;
  const callee = e.expression;
  if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.name) && callee.name.text === "setInterval") {
    return L.builtinNamespaceModuleOf(callee.expression) === "timers/promises" ? e : null;
  }
  if (ts.isIdentifier(callee)) {
    const bi = L.builtinImportOf(callee);
    return bi?.module === "timers/promises" && bi.member === "setInterval" ? e : null;
  }
  return null;
}

/** `for await (const x of tp.setInterval(ms, value, options)) body` — the
 * timers/promises interval iterator, lowered as a loop over the runtime's
 * interval record (scr_tp_interval.c), with Node's generator semantics:
 *
 *   { const %d = <delay>; const %v = <value>; const %s = <signal>;
 *     const %h = tp.intervalOpen(%d, %s, <ref>);      // Node's first next()
 *     try {
 *       while (true) {
 *         await tp.intervalNext(%h);                  // one tick, or AbortError
 *         const x = %v;  <body>
 *       }
 *     } finally { tp.intervalClose(%h); }             // break, return, throw, abort
 *   }
 *
 * The loop closes on EVERY exit, as Node's generator finally does. An
 * unlabeled break binds to the loop marker; a labeled jump past the loop
 * refuses through the same hasEscapingLabeledJump guard the generator uses.
 * A call whose value is omitted yields undefined, as Node does. */
export function lowerForAwaitTimersInterval(
  L: Lowerer,
  stmt: ts.ForOfStatement,
  call: ts.CallExpression,
  labels?: string[],
): IrStmt {
  if (!L.ctx.isAsync) {
    L.unsupported("SC1090", stmt, "top-level 'for await' (await outside async functions)");
  }
  if (!ts.isVariableDeclarationList(stmt.initializer)) {
    L.unsupported(
      "SC1090",
      stmt.initializer,
      "for-await over a pre-declared variable (declare the loop variable in the loop: for await (const x of ...))",
    );
  }
  const list = stmt.initializer;
  if ((list.flags & ts.NodeFlags.Using) !== 0) {
    L.unsupported("SC1090", list, "'using' declarations (dispose-at-scope-exit semantics)");
  }
  const isConst = (list.flags & ts.NodeFlags.Const) !== 0;
  const isLet = (list.flags & ts.NodeFlags.Let) !== 0;
  if (!isConst && !isLet) L.unsupported("SC1030", list, "'var' loop bindings in 'for await' (use const)");
  const decl = list.declarations[0]!;
  if (!ts.isIdentifier(decl.name)) L.unsupported("SC1031", decl.name);
  if (call.arguments.length > 3 || call.arguments.some((a) => ts.isSpreadElement(a))) {
    L.unsupported(
      "SC1090",
      call,
      "timers/promises setInterval with more than three arguments or a spread (setInterval(delay?, value?, options?) is the shape)",
    );
  }
  const loc = locOf(stmt);
  const [delayArg, valueArg, optionsArg] = call.arguments;
  // Node's order: delay, value, then the options members (signal before ref).
  const delay: IrExpr = delayArg
    ? timerDelayArg(L, delayArg, loc)
    : { kind: "numLit", value: 1, type: F64, loc };
  const value: IrExpr = valueArg
    ? L.lowerExpr(valueArg)
    : { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc };
  const { signal, refed } = lowerTpOptions(L, optionsArg, loc);
  const unitValue = isUnitType(value.type);
  if (unitValue && value.kind !== "unitLit") {
    L.unsupported(
      "SC1090",
      valueArg ?? call,
      "timers/promises setInterval with a non-literal undefined-typed value",
    );
  }
  const elemT: IrType = unitValue ? unitOnlyUnion(L.unions) : value.type;
  L.scopes.push(new Map());
  try {
    const dLocal = L.declareHiddenLocal("%ivd", F64);
    const vLocal = unitValue ? null : L.declareHiddenLocal("%ivv", value.type);
    const sLocal = signal ? L.declareHiddenLocal("%ivs", signal.type) : null;
    const rLocal = L.declareHiddenLocal("%ivr", BOOL);
    const hLocal = L.declareHiddenLocal("%ivh", F64);
    const x = L.declareLocal(decl.name, decl.name.text, elemT, isLet);
    const ref = (l: { id: string }, t: IrType): IrExpr => ({ kind: "varRef", localId: l.id, type: t, loc });
    const open: IrExpr = signal
      ? { kind: "libCall", fn: "tp.intervalOpenS", args: [ref(dLocal, F64), ref(sLocal!, signal.type), ref(rLocal, BOOL)], type: F64, loc }
      : { kind: "libCall", fn: "tp.intervalOpen", args: [ref(dLocal, F64), ref(rLocal, BOOL)], type: F64, loc };
    const xInit: IrExpr = vLocal
      ? ref(vLocal, value.type)
      : (L.unassignedSlotInit(elemT, loc) ?? { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc });
    const next: IrStmt = {
      kind: "exprStmt",
      expr: {
        kind: "awaitExpr",
        value: { kind: "libCall", fn: "tp.intervalNext", args: [ref(hLocal, F64)], type: { kind: "promise", inner: VOID }, loc },
        type: VOID,
        loc,
      },
      loc,
    };
    // The loop is ALWAYS inside the finally: a labeled jump past it reaches the
    // tryFinally and refuses (SC1090), where the generator form's non-wrapped
    // placement would skip the close and leave the interval armed.
    const head: IrStmt[] = [next, { kind: "varDecl", localId: x.id, init: xInit, loc }];
    const body = L.inCtl("tryFinally", () => L.inCtl("loop", () => L.lowerScopedBlock(stmt.statement), labels));
    // Node's for-await awaits IteratorClose (return()) on break, return and
    // body throw: one microtask hop. A throw out of next() (the abort) never
    // calls return(), so the runtime answers which exit this is
    // (tp.intervalAwaitClose: false once a next() has rejected). The question
    // is a call, not a flag the loop writes: an assignment placed after an
    // awaited rejection is not skipped on the backends (measured).
    const closeAwaited: IrStmt = {
      kind: "exprStmt",
      expr: {
        kind: "awaitExpr",
        value: { kind: "libCall", fn: "tp.intervalCloseP", args: [ref(hLocal, F64)], type: { kind: "promise", inner: VOID }, loc },
        type: VOID,
        loc,
      },
      loc,
    };
    const closeNow: IrStmt = {
      kind: "exprStmt",
      expr: { kind: "libCall", fn: "tp.intervalClose", args: [ref(hLocal, F64)], type: VOID, loc },
      loc,
    };
    const close: IrStmt = {
      kind: "if",
      cond: {
        kind: "libCall",
        fn: "tp.intervalAwaitClose",
        args: [ref(hLocal, F64)],
        type: BOOL,
        loc,
      },
      then: [closeAwaited],
      else_: [closeNow],
      loc,
    };
    const loop: IrStmt = {
      kind: "while",
      cond: { kind: "boolLit", value: true, type: BOOL, loc },
      body: [...head, ...body],
      ...(labels && { labels }),
      loc,
    };
    const stmts: IrStmt[] = [
      { kind: "varDecl", localId: dLocal.id, init: delay, loc },
      ...(vLocal ? [{ kind: "varDecl" as const, localId: vLocal.id, init: value, loc }] : []),
      ...(sLocal ? [{ kind: "varDecl" as const, localId: sLocal.id, init: signal!, loc }] : []),
      { kind: "varDecl", localId: rLocal.id, init: refed, loc },
      { kind: "varDecl", localId: hLocal.id, init: open, loc },
      { kind: "tryCatch", tryBody: [loop], catchBody: null, catchLocalId: null, finallyBody: [close], loc },
    ];
    return { kind: "block", body: stmts, loc };
  } finally {
    L.scopes.pop();
  }
}
