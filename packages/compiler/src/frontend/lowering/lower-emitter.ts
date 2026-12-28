/* The node:events EventEmitter lowering (the spoke-module pattern, like
 * lower-server.ts): every EMITTER_API_MEMBERS method call on a receiver
 * whose class roots at %EventEmitter lands here, from
 * lowerObjectMethodCall.
 *
 * THE TYPING STANCE. Node types EventEmitter untyped — `emit(name,
 * ...args: any[])`, listeners `(...args: any[]) => void` — which has no
 * static lowering. The honest model here is per-event monomorphization:
 * event names must be compile-time string literals (the net/http/process
 * precedent), and each event name gets ONE argument tuple, unified across
 * the whole program (a pre-pass scans every emit site's argument types
 * and every registered listener's annotated parameter types). Emit sites
 * must supply exactly the tuple; listeners may declare any PREFIX of it
 * (Node calls listeners with all arguments; extra parameters would read
 * undefined and have no honest type). The table is program-global, not
 * per-class: every emitter class shares the %EventEmitter root and
 * upcasts alias freely, so per-class tables would be unsound. The JS
 * lane's unannotated listeners (checker `any` — dyn) do not fence: they
 * register through the checked-dynamic boundary (lowerDynListenerCall —
 * emit arguments box to dyn, JS-exact arity, the original kept as the
 * registry entry's identity). What the static model cannot carry is
 * fenced with its own words: non-literal names, symbol names,
 * conflicting tuples, the meta-events' listener-function argument (meta
 * listeners take at most the event name; dyn meta listeners fence — Node
 * passes the listener function second, which has no dyn conversion), and
 * listeners()/rawListeners() of an event with any dyn-flavored
 * registration (the bucket has no one honest element type).
 *
 * Two special names: 'error' is forced to the one-%Error tuple (emit
 * routes through emitter.emitError — no listener means the payload
 * THROWS, Node's contract — and subclass payloads upcast to the root);
 * 'newListener'/'removeListener' are forced to the one-string tuple (the
 * runtime emits them internally with the affected event's name).
 *
 * One member is overridable: `emit`, in the forwarding shape — see the
 * emit-overrides block at the bottom of this file (per-event
 * monomorphization of the override body, dispatch on the dynamic class,
 * super.emit as the prototype chain). */
import * as ts from "../ts7/adapter.js";
import type { Lowerer } from "./lowerer.js";
import { declSymbolOf } from "./lower-modules.js";
import { lowerFunction, v8CallSite, type FnSig } from "./lower-calls.js";
import { dynFallbackType, dynUndefinedExpr, newFnCtx } from "./lowerer.js";
import type { ClassInfo } from "./lower-classes.js";
import { isJsSourceFile, locOf } from "../program.js";
import { lowerDynObjectLiteral } from "./lower-exprs.js";
import { EMITTER_MIXIN_FIELD_NAME, funcOf, strandTrap, arrayOf, BOOL, canBoxFuncIntoDyn, canConvertToDyn, canDynCheckTo, DYN, F64, IrExpr, IrFunction, IrLocal, IrParam, IrStmt, IrType, isUnitType, STRING, SrcLoc, typeEquals, typeKey, VOID, RUNTIME_EMITTER_CLASS } from "../../ir/nodes.js";
import { twinIdentOf, twinMarkOf } from "./emitter-twin.js";
import { streamForcedTuple, streamSidesOf } from "./lower-stream.js";
import { handlerFnTypeNodeOf } from "../types.js";

/** True when the class descends from (or is) the runtime emitter. */
/** A class whose emitter API is grafted on by applyMixin(Y, EventEmitter) (lower-emitter-mixin.ts): its emit and listener sites feed the event tables like an emitter-rooted class. */
export function emitterRootedOrGrafted(L: Lowerer, info: ClassInfo | undefined | null): boolean {
  if (emitterRooted(L, info)) return true;
  for (let c: ClassInfo | null | undefined = info; c; c = c.base) {
    if (c.emitterMixin === true) return true;
  }
  return false;
}

export function emitterRooted(L: Lowerer, info: ClassInfo | undefined | null): boolean {
  for (let c: ClassInfo | null = info ?? null; c; c = c.base) {
    if (c.builtinEmitter) return true;
  }
  return false;
}

/** Event tables are keyed by (declaring emitter class, event name): two classes
 * that each extend EventEmitter may both emit 'end' with different arguments
 * (Connection's `end` takes none, Query's takes the results), and the
 * program-wide name table would unify them into a conflict. The root of a
 * receiver is the class DIRECTLY under the builtin emitter on its base chain
 * (or the builtin itself for a plain EventEmitter), so a subclass shares its
 * base's key and a listener resolves through the receiver's static class.
 * "*" marks a receiver that is not emitter-rooted. Meta and error events are
 * program-wide by Node's own contract and keep their bare name. */
const EMITTER_ROOT_IDS = new WeakMap<object, number>();
let emitterRootNext = 1;
export function emitterRootKey(info: ClassInfo | undefined | null): string {
  let c: ClassInfo | null = info ?? null;
  let prev: ClassInfo | null = null;
  while (c && !c.builtinEmitter) {
    prev = c;
    c = c.base;
  }
  if (!c) {
    // applyMixin(Y, EventEmitter) grafts (lower-emitter-mixin.ts) have no builtin
    // emitter on their chain. Their events are keyed by the TOP grafted class,
    // so two unrelated grafted classes never unify their tuples (Redis and
    // Cluster both emit '-node' with different arities in Node).
    let g: ClassInfo | null = info ?? null;
    let graftTop: ClassInfo | null = null;
    while (g) {
      if (g.emitterMixin === true) graftTop = g;
      g = g.base;
    }
    if (graftTop === null) return "*";
    let gid = EMITTER_ROOT_IDS.get(graftTop);
    if (gid === undefined) {
      gid = emitterRootNext++;
      EMITTER_ROOT_IDS.set(graftTop, gid);
    }
    return `#${gid}`;
  }
  const top: ClassInfo = prev ?? c;
  let id = EMITTER_ROOT_IDS.get(top);
  if (id === undefined) {
    id = emitterRootNext++;
    EMITTER_ROOT_IDS.set(top, id);
  }
  return `#${id}`;
}
export function evTableKey(info: ClassInfo | undefined | null, name: string): string {
  if (name === "error" || META_EVENTS.has(name)) return name;
  return `${emitterRootKey(info)}\u0000${name}`;
}
/** The table entry an event resolves to from a receiver root. A receiver of
 * unknown class registers into its own "*" bucket; when the root has no
 * entry for the name, that bucket is the one a listener on this receiver can
 * reach, so it answers. */
function sigAt(table: Map<string, EventSig>, key: string): EventSig | undefined {
  const direct = table.get(key);
  if (direct !== undefined) return direct;
  const i = key.indexOf("\u0000");
  if (i < 0) return undefined;
  return table.get(`*${key.slice(i)}`);
}

/** The bare event name a table key stands for (for diagnostics). */
export function evDisplayName(key: string): string {
  const i = key.indexOf("\u0000");
  return i < 0 ? key : key.slice(i + 1);
}

const REGISTER_MEMBERS: ReadonlySet<string> = new Set([
  "on", "addListener", "once", "prependListener", "prependOnceListener",
]);

const META_EVENTS: ReadonlySet<string> = new Set(["newListener", "removeListener"]);

interface EventSig {
  /** The unified argument tuple, positions in emit order. */
  tuple: IrType[];
  /** True once ANY emit site pinned the arity/types (listeners may then
   * only prefix it; without one, the longest listener defines the tuple). */
  fromEmit: boolean;
  /** A human-readable conflict, reported at every touching site. */
  conflict: string | null;
  /** True when ANY registration site's listener is dyn-flavored (a
   * checked-dynamic value, or a function whose parameters include dyn —
   * the JS lane's unannotated listeners). Such listeners register through
   * a dyn-converting adapter; they impose no tuple constraint (a dyn
   * parameter takes anything, including undefined beyond the tuple), and
   * the event's runtime bucket may hold originals of MIXED signatures —
   * so listeners()/rawListeners() have no one honest element type. */
  dynListener: boolean;
  /** True when a TYPED listener (one declaring at least one parameter with a
   * static type, or an unmapped one) pins this event's positions. Only an
   * event no typed listener pins may widen a disagreeing position to dyn:
   * a typed listener's declared type is the one thing the tuple must not
   * widen past. Set once the whole table is built (see listenedNames). */
  listened: boolean;
  /** Where the first registration of this event on a listener that is NOT dyn-flavored
   * sits, parameterless ones included: such a listener is registered without a dyn
   * box (scr_ee_add with no box), so an emit whose argument list is dynamic traps on it
   * at run time. Null when every registration is dyn-flavored. Set once the table is built. */
  typedRegisteredAt: string | null;
  /** Where a typed listener of this event has a function type with no dyn box (null when every typed
   * registration boxes): the only registrations a dynamic-list emit cannot reach. */
  typedUnboxableAt: string | null;
}

/** Which event names the program REGISTERS a listener for — the syntactic
 * over-approximation, collected by the same walk that builds the table but
 * kept deliberately separate from it.
 *
 * The table cannot answer this question. A name is absent from the table
 * both when nothing anywhere touches it AND when every site that touches
 * it had a type that did not map (mergeEmit/mergeListener drop such a site
 * before sigOf ever runs). Reading "absent from the table" as "nobody
 * listens" would therefore silently drop an emit whose listener exists but
 * whose parameter type failed to map — a wrong value, not a fence. This
 * set records the REGISTRATION SITE itself, types be damned.
 *
 * `opaque` is the escape hatch: a registration whose event name is not a
 * compile-time literal could name anything, so once one exists no name is
 * provably unobserved. Registrations on a receiver that definitely is not
 * an emitter (a mapped object class that does not root at %EventEmitter)
 * are the only ones excluded — everything unresolved counts. */
interface EmitterRegistrations {
  names: ReadonlySet<string>;
  /** Registered table keys (see evTableKey): a literal registration on a
   * typed receiver, or "*"-keyed for a receiver that is not emitter-rooted. */
  keys: ReadonlySet<string>;
  opaque: boolean;
  /** Where the first opaque registration is, for SCRIPTC_NOOPEMIT_WHY. */
  opaqueAt: string | null;
  /** Every literal event name an emit names, on ANY receiver (a dyn
   * receiver's emit included). */
  emitted: ReadonlySet<string>;
}

/** `super.on(event, listener)` inside `on`'s own declaration — the
 * type-only override forwarder every typed-events class writes (see
 * superDelegationReason, which ERASES it). Its event name is never a
 * literal, but it registers nothing of its own: it forwards whatever its
 * caller passed, and each of those callers is a registration site the scan
 * sees in its own right. Counting it would make every typed-events program
 * opaque forever. */
function isSameNameSuperForward(access: ts.PropertyAccessExpression, member: string): boolean {
  if (access.expression.kind !== ts.SyntaxKind.SuperKeyword) return false;
  for (let p: ts.Node | undefined = access.parent; p; p = p.parent) {
    if (p.kind === ts.SyntaxKind.MethodDeclaration) {
      const m = p as ts.MethodDeclaration;
      return m.name !== undefined && ts.isIdentifier(m.name) && m.name.text === member;
    }
    if (p.kind === ts.SyntaxKind.ClassDeclaration || p.kind === ts.SyntaxKind.ClassExpression) return false;
  }
  return false;
}

/** The program-wide event-signature table, built lazily on the first
 * emitter lowering (class shapes are collected before any body lowers, so
 * receiver classes resolve). The scan is DIAGNOSTIC-FREE: unmappable
 * types and non-literal names are simply not candidates — the touching
 * sites speak for themselves when they lower. */
function emitterEvents(L: Lowerer): Map<string, EventSig> {
  const holder = L as unknown as {
    emitterEventTable?: Map<string, EventSig>;
    emitterRegistrations?: EmitterRegistrations;
  };
  if (holder.emitterEventTable) return holder.emitterEventTable;
  const table = new Map<string, EventSig>();
  /** Bare event names a typed listener pins, in ANY emitter root: a listener
   * on an unknown-class receiver (the "*" bucket) can observe emits of a
   * known root at run time, so a pin must not stop at its own key. Filled by
   * the listener pass, which runs before every emit, so the emit pass reads a
   * complete set. */
  const listenedNames = new Set<string>();
  /** Bare event name -> location of the first non-dyn-flavored listener registration (any arity). */
  const typedRegisteredAt = new Map<string, string>();
  /** Bare event name -> location of the first typed listener registration whose function type has
   * no dyn function box (canBoxFuncIntoDyn): a dynamic-list emit cannot reach it, so it is the one
   * reason left to refuse an `emit.apply`. Unknown listener types count as unboxable. */
  const typedUnboxableAt = new Map<string, string>();
  const sigOf = (name: string): EventSig => {
    let sig = table.get(name);
    if (!sig) table.set(name, (sig = { tuple: [], fromEmit: false, conflict: null, dynListener: false, listened: false, typedRegisteredAt: null, typedUnboxableAt: null }));
    return sig;
  };
  // The two forced tuples (see the header comment).
  table.set("error", { tuple: [{ kind: "object", className: "%Error" }], fromEmit: true, conflict: null, dynListener: false, listened: false, typedRegisteredAt: null, typedUnboxableAt: null });
  table.set("newListener", { tuple: [STRING], fromEmit: true, conflict: null, dynListener: false, listened: false, typedRegisteredAt: null, typedUnboxableAt: null });
  table.set("removeListener", { tuple: [STRING], fromEmit: true, conflict: null, dynListener: false, listened: false, typedRegisteredAt: null, typedUnboxableAt: null });

  const fmt = (t: IrType): string => L.fmt(t);
  /** True when `arm` is one of `u`'s own arms. */
  const isArmOf = (u: IrType, arm: IrType): boolean =>
    u.kind === "union" && (L.unions.get(u.unionId)?.arms ?? []).some((x) => typeEquals(x, arm));
  /** One position's unified type, or null when the two sites disagree.
   *
   * Equal types unify to themselves. Beyond that, exactly one pairing
   * unifies: a LISTENER's declared UNION against one of its own ARMS
   * supplied by an emit. That is not a concession — it is what the emit
   * site already compiles to. Its payload is lowered EXPECTING the unified
   * tuple (the lowerExprExpecting below), so a literal written for one arm
   * is wrapped into the union right there; the listener observes exactly
   * the type it declared, and no shape reaches it that its own union does
   * not admit. Demanding typeEquals rejected the very pairing the lowering
   * was already prepared to perform: on zapo, `emit('connection', {status:
   * 'open', ..., code: null})` against `on('connection', (event:
   * WaConnectionEvent) => ...)` conflicted the event, which fences EVERY
   * site that touches it.
   *
   * The union may only ever come from the LISTENER side. An emit widening a
   * position past what a listener declared is the unsound direction — the
   * listener would be handed a shape it never agreed to read — so it keeps
   * the conflict. */
  const unifyPos = (recorded: IrType, incoming: IrType, unionSide: "recorded" | "incoming"): IrType | null => {
    if (typeEquals(recorded, incoming)) return recorded;
    if (unionSide === "recorded" && isArmOf(recorded, incoming)) return recorded;
    if (unionSide === "incoming" && isArmOf(incoming, recorded)) return incoming;
    // A DYN position against a DECLARED one was unified here for a while —
    // the emit converts through the checked extraction, so it would have been
    // sound. It is REMOVED because it fired nowhere: not in any corpus entry,
    // not in any repro of mine, and not once in zapo's 46 225 statements
    // under the [unify] probe. A rule with no exercise is a rule nobody can
    // say is right, and this file has enough of those already. The shape that
    // looked like it needed it — `{node, frame}` out of an untyped emitter's
    // callback — is a RECORD whose FIELDS are dyn, not a dyn position, and it
    // is answered by the emit-payload shape instead.
    // NOT the same rule as unifyEmitPos's widening (below): that one runs only
    // where no typed listener reads the position, so there is no declared type
    // to be unsound against, and it has an exercise (mysql2 'warn').
    return null;
  };
  /** Both sides carry one dyn value: each is dyn already or converts into one
   * (the same boxing an emit payload gets in lowerExprExpecting). */
  const dynJoinable = (a: IrType, b: IrType): boolean => {
    const conv = (t: IrType): boolean =>
      t.kind === "dyn" || isUnitType(t) || canConvertToDyn(t, (id) => L.shapes.get(id), (id) => L.unions.get(id));
    return conv(a) && conv(b);
  };
  /** An emit's position against the recorded one: exact unification. A
   * disagreement widens the position to dyn in two cases, and only these:
   * an event with an unannotated listener (dyn parameters take anything),
   * and an event NO typed listener pins whose two sides both convert to dyn.
   * The second is the mysql2 'warn' shape: `emit('warn', err)` with an Error
   * at one site and an `unknown` at another, and no listener anywhere. No
   * declared listener type is widened past there, so the listener-side
   * soundness rule (unifyPos) is not in question; the emitted values are
   * boxed and no reader sees them. A pinned event keeps the conflict. */
  const unifyEmitPos = (name: string, sig: EventSig, recorded: IrType, incoming: IrType): IrType | null =>
    unifyPos(recorded, incoming, "recorded") ??
    (sig.dynListener || (!listenedNames.has(evDisplayName(name)) && dynJoinable(recorded, incoming)) ? DYN : null);
  const mergeEmit = (name: string, rawArgs: (IrType | null)[]): void => {
    // An `undefined` argument (`emit('fields', void 0)`) maps to void. On an
    // event with an unannotated (checked-dynamic) listener that position
    // is a dyn one: every other site of the event feeds it values of other
    // types, and the listener's parameter is dyn, so the undefined rides as
    // the dyn undefined. A position nothing dyn-flavored listens to keeps
    // its exact type (a typed `undefined` listener still unifies by equality).
    const dynListened = table.get(name)?.dynListener === true;
    let args = dynListened ? rawArgs.map((a) => (a !== null && a.kind === "void" ? DYN : a)) : rawArgs;
    if (args.some((a) => a === null)) {
      // An UNMAPPED argument. `this.emit('x', { node, frame })` re-emitting
      // an UNTYPED emitter's callback parameters is a record whose FIELDS
      // are `any`, and `any` maps nowhere without --dynamic, so the emit
      // contributed nothing and the event's tuple stayed EMPTY -- which is
      // then the arity fence, on an event whose only listeners are exactly
      // the ones that would have read a dyn.
      //
      // Record DYN for those positions instead, but ONLY for an event
      // NOTHING has recorded a tuple for. A position a listener (or an
      // earlier emit) pinned keeps the skip: widening it to dyn conflicts
      // the event, and a conflict fences EVERY site that touches it where
      // today only this one does. So the rule can add a tuple where there
      // was none and can never rewrite one that exists.
      //
      // The dispatch that results is the one a checked-dynamic listener
      // already takes, and a checked-dynamic listener is what an event in
      // this state has: an unannotated `on('x', (event) => ...)` sets
      // dynListener and constrains nothing, which is how the tuple came to
      // be empty while the bucket is full.
      const recorded = table.get(name);
      // An event with a checked-dynamic listener (unannotated parameters)
      // already takes anything in every position, so a dyn argument can
      // only widen it harmlessly.
      // A tuple that only shorter LISTENERS defined cannot take this emit's arity (every such site refused): the unmapped
      // positions keep what a listener declared there and are dyn beyond it.
      const outgrows = recorded !== undefined && !recorded.fromEmit && args.length > recorded.tuple.length;
      if (recorded !== undefined && (recorded.tuple.length > 0 || recorded.fromEmit) && !recorded.dynListener && !outgrows) return;
      args = args.map((a, i) => a ?? (outgrows ? recorded!.tuple[i] : undefined) ?? DYN);
    }
    const tuple = [...(args as IrType[])];
    const sig = sigOf(name);
    if (sig.conflict) return;
    if (!sig.fromEmit) {
      // Listener prefixes seen so far must fit under this tuple.
      if (sig.tuple.length > tuple.length) {
        sig.conflict = `a listener declares ${sig.tuple.length} parameters but an emit supplies ${tuple.length} arguments`;
        return;
      }
      for (let i = 0; i < sig.tuple.length; i++) {
        // The recorded type is a LISTENER's here (nothing has emitted yet),
        // so it is the side allowed to be the union.
        const u = unifyEmitPos(name, sig, sig.tuple[i]!, tuple[i]!);
        if (u === null) {
          sig.conflict = `position ${i} is '${fmt(sig.tuple[i]!)}' at one site and '${fmt(tuple[i]!)}' at another`;
          return;
        }
        tuple[i] = u;
      }
      sig.tuple = tuple;
      sig.fromEmit = true;
      return;
    }
    if (sig.tuple.length !== tuple.length) {
      // Emit sites of different arity (`emit('result', rs)` and `emit('result',
      // row, index)`): Node hands each listener what that call passed and a
      // missing trailing argument reads undefined. With an unannotated
      // listener (dyn parameters, which take anything including undefined)
      // the event's tuple is the LONGEST one with the positions only some
      // sites supply widened to dyn; the shorter sites pad with the dyn
      // undefined. Typed listeners keep the strict rule. An event no typed
      // listener pins takes the same widening: with no reader to hand a
      // position to, the trailing ones are dyn and the shorter sites pad.
      if (!sig.dynListener && listenedNames.has(evDisplayName(name))) {
        sig.conflict = `emit sites supply ${sig.tuple.length} and ${tuple.length} arguments`;
        return;
      }
      const shared = Math.min(sig.tuple.length, tuple.length);
      const merged: IrType[] = [];
      for (let i = 0; i < Math.max(sig.tuple.length, tuple.length); i++) {
        if (i >= shared) {
          merged.push(DYN);
          continue;
        }
        const u = unifyEmitPos(name, sig, sig.tuple[i]!, tuple[i]!);
        if (u === null) {
          sig.conflict = `position ${i} is '${fmt(sig.tuple[i]!)}' at one site and '${fmt(tuple[i]!)}' at another`;
          return;
        }
        merged.push(u);
      }
      sig.tuple = merged;
      return;
    }
    for (let i = 0; i < tuple.length; i++) {
      // A position already widened to a listener's union absorbs a later
      // emit of any of its arms; two emits alone keep the strict rule.
      const u = unifyEmitPos(name, sig, sig.tuple[i]!, tuple[i]!);
      if (u === null) {
        sig.conflict = `position ${i} is '${fmt(sig.tuple[i]!)}' at one site and '${fmt(tuple[i]!)}' at another`;
        return;
      }
      sig.tuple[i] = u;
    }
  };
  const mergeListener = (name: string, params: (IrType | null)[]): void => {
    // A parameterless listener constrains nothing; any other typed one, and
    // an unmapped one (its declaration is unknown), pins the event.
    if (params.length > 0) listenedNames.add(evDisplayName(name));
    if (params.some((p) => p === null)) return;
    // COPIED: the widening below writes the unified type back, and `params`
    // is the listener's own func-type parameter list — mutating it would
    // rewrite the listener's type behind the site's back.
    const prefix = [...(params as IrType[])];
    const sig = sigOf(name);
    if (sig.conflict) return;
    if (sig.fromEmit) {
      if (prefix.length > sig.tuple.length) {
        sig.conflict = `a listener declares ${prefix.length} parameters but emits supply ${sig.tuple.length} arguments`;
        return;
      }
    } else if (prefix.length > sig.tuple.length) {
      // The longest listener extends the provisional tuple.
      for (let i = 0; i < sig.tuple.length; i++) {
        const u = unifyPos(sig.tuple[i]!, prefix[i]!, "incoming");
        if (u === null) {
          sig.conflict = `position ${i} is '${fmt(sig.tuple[i]!)}' at one site and '${fmt(prefix[i]!)}' at another`;
          return;
        }
        prefix[i] = u;
      }
      sig.tuple = prefix;
      return;
    }
    for (let i = 0; i < prefix.length; i++) {
      // The INCOMING type is this listener's declaration, so it is the side
      // allowed to be the union: a listener may widen a position an emit
      // pinned to one of its arms. The reverse — a listener NARROWER than
      // the recorded tuple — keeps the conflict, since the runtime would
      // hand it values its own parameter type does not admit.
      const u = unifyPos(sig.tuple[i]!, prefix[i]!, "incoming");
      if (u === null) {
        sig.conflict = `position ${i} is '${fmt(sig.tuple[i]!)}' at one site and '${fmt(prefix[i]!)}' at another`;
        return;
      }
      sig.tuple[i] = u;
    }
  };

  // LISTENERS ARE MERGED FIRST, program-wide, before any emit.
  //
  // The listener's declared parameter type is the authority on an event's
  // tuple — an emit has to fit under it, not the other way round — and a
  // single pass in source order does not deliver that. A class emitting two
  // arms of its own union event from its own methods is scanned before any
  // caller registers a listener, so the first emit pins one arm, the second
  // meets it as a plain record rather than as a union, and the event
  // conflicts before the declaration that would have unified them is ever
  // seen. Which spelling compiled then depended on where in the program the
  // `on` happened to sit.
  //
  // Collecting is one cheap syntactic pass; the type-heavy merging is what
  // gets ordered, so nothing is scanned twice.
  const sites: { isEmit: boolean; name: string; key: string; node: ts.CallExpression }[] = [];
  // Listener registrations on the program-wide names (error, the meta events).
  // They are never merged (their tuples are forced), but a non-dyn one is still
  // registered without a dyn box, and an emit.apply reaching it traps.
  const metaListeners: { name: string; node: ts.CallExpression }[] = [];
  const computedEmits: { node: ts.CallExpression; info: ClassInfo | undefined }[] = [];
  const registered = new Set<string>();
  const registeredKeys = new Set<string>();
  let opaqueRegistration = false;
  let opaqueAt: string | null = null;
  const emittedNames = new Set<string>();
  for (const sf of L.program.getSourceFiles()) {
    if (sf.isDeclarationFile) continue;
    const walk = (node: ts.Node): void => {
      ts.forEachChild(node, walk);
      if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return;
      const member = node.expression.name.text;
      const isEmit = member === "emit";
      if (!isEmit && !REGISTER_MEMBERS.has(member)) return;
      const arg0 = node.arguments[0];
      if (!arg0) {
        // `on()` with no arguments cannot register anything, but `once(em,
        // name)` — the promise form — reaches here as a property-access
        // call whose FIRST argument is the emitter. That shape is covered
        // below by the non-literal branch, not by this one.
        return;
      }
      let recvT: IrType | null = null;
      let nameT: ts.Type | null = null;
      let resolved = true;
      try {
        recvT = L.mapTypeOf(L.typeOf(node.expression.expression));
        nameT = L.typeOf(arg0);
      } catch {
        resolved = false;
      }
      if (!isEmit && !isSameNameSuperForward(node.expression, member)) {
        // A receiver that MAPPED to a class not rooted at %EventEmitter is
        // the one case that provably cannot reach an emitter's registry.
        // Records (the plugin-context idiom: `ctx.on` holding
        // `client.on.bind(client)`), dyn, and everything unresolved all
        // count as a registration.
        const notAnEmitter =
          resolved && recvT?.kind === "object" && !emitterRootedOrGrafted(L, L.classes.get(recvT.className));
        if (!notAnEmitter) {
          const loopNames = resolved && nameT !== null && !nameT.isStringLiteralType() ? loopLiteralNamesOf(L, arg0) : null;
          if (resolved && nameT !== null && nameT.isStringLiteralType()) {
            registered.add(nameT.value);
            registeredKeys.add(evTableKey(recvT?.kind === "object" ? L.classes.get(recvT.className) : undefined, nameT.value));
          }
          else if (loopNames !== null) {
            // A loop-bound name: its closed literal set registers each name.
            for (const n of loopNames) {
              registered.add(n);
              registeredKeys.add(evTableKey(recvT?.kind === "object" ? L.classes.get(recvT.className) : undefined, n));
            }
          }
          else {
            opaqueRegistration = true;
            if (opaqueAt === null) {
              const l = locOf(node);
              opaqueAt = `${l.file}@${l.start}`;
            }
          }
        }
      }
      if (!resolved || nameT === null) return; // checker trouble is the lowering's business, not the scan's
      if (isEmit && nameT.isStringLiteralType()) emittedNames.add(nameT.value);
      if (recvT?.kind !== "object" || !emitterRootedOrGrafted(L, L.classes.get(recvT.className))) return;
      if (!nameT.isStringLiteralType()) {
        // A computed emit contributes its payload to every name it can carry
        // (see computedEmitNames); resolved after the registration walk.
        // A forwarder (`super.emit(event, ...args)`) carries no payload of its
        // own: its values are its callers' emits, which the scan sees directly.
        // Pinning its spread to every name would unify the callers' tuples away.
        if (isEmit && !node.arguments.slice(1).some((a) => ts.isSpreadElement(a))) {
          computedEmits.push({ node, info: L.classes.get(recvT.className) });
        }
        return;
      }
      const name = nameT.value;
      if (META_EVENTS.has(name) || name === "error") {
        if (!isEmit) metaListeners.push({ name, node });
        return; // forced tuples
      }
      // Stream receivers' runtime-emitted events carry PER-BASE forced
      // tuples (lower-stream.ts) — their sites never join the program-
      // global table, so a stream's 'data' cannot collide with a user
      // event named 'data' on a plain emitter.
      if (streamForcedTuple(L, L.classes.get(recvT.className), name) !== null) return;
      sites.push({ isEmit, name, node, key: evTableKey(L.classes.get(recvT.className), name) });
    };
    walk(sf);
  }
  // Computed emits: each candidate name of the receiver's root contributes the
  // emit's payload to its tuple, exactly as a literal emit of that name would.
  // A union of literals names exactly its members; a plain string names every
  // registered key on the root, plus the "*" bucket (unknown-class listeners).
  for (const { node, info } of computedEmits) {
    const nameT = L.typeOf(node.arguments[0]!);
    let names: string[];
    const loopNames = loopLiteralNamesOf(L, node.arguments[0]!);
    if (nameT.isUnionType() && ts.constituentTypes(nameT).every((c) => c.isStringLiteralType())) {
      names = ts.constituentTypes(nameT).map((c) => (c as unknown as { value: string }).value);
    } else if (loopNames !== null) {
      names = loopNames;
    } else {
      const root = emitterRootKey(info);
      names = [];
      for (const k of registeredKeys) {
        if (k.startsWith(`${root}\u0000`) || k.startsWith("*\u0000")) names.push(evDisplayName(k));
      }
    }
    for (const name of names) {
      if (META_EVENTS.has(name) || name === "error") continue;
      if (streamForcedTuple(L, info, name) !== null) continue;
      sites.push({ isEmit: true, name, key: evTableKey(info, name), node });
    }
  }
  for (const pass of [false, true]) {
    for (const { isEmit, key, node } of sites) {
      if (isEmit !== pass) continue;
      try {
        if (isEmit) {
          mergeEmit(key, node.arguments.slice(1).map((a) => L.mapTypeOf(L.typeOf(a))));
        } else if (node.arguments[1]) {
          const cbCt = L.typeOf(node.arguments[1]);
          const cbT = L.mapTypeOf(cbCt) ?? dynFallbackType(L, node.arguments[1], cbCt);
          // Dyn-flavored listeners (a checked-dynamic value, or a func
          // with dyn parameters — the JS lane) register through the
          // adapter and constrain nothing: a dyn parameter accepts any
          // tuple position, and positions past the tuple read the boxed
          // undefined (exactly JS's extra-parameter semantics).
          if (cbT?.kind === "dyn" || (cbT?.kind === "func" && cbT.params.some((p) => p.kind === "dyn"))) {
            sigOf(key).dynListener = true;
          } else {
            if (cbT?.kind === "func") mergeListener(key, cbT.params);
            // Any non-dyn listener is registered without a dyn box, parameterless
            // ones included (mergeListener pins only the typed ones).
            if (!typedRegisteredAt.has(evDisplayName(key))) typedRegisteredAt.set(evDisplayName(key), locOf(node).file + "@" + locOf(node).start);
            if (cbT?.kind !== "func" || !canBoxFuncIntoDyn(cbT, (id: string) => L.shapes.get(id), (id: string) => L.unions.get(id))) {
              if (!typedUnboxableAt.has(evDisplayName(key))) typedUnboxableAt.set(evDisplayName(key), locOf(node).file + "@" + locOf(node).start);
            }
          }
        }
      } catch {
        // Not a candidate for the signature, but its registration still exists:
        // an unknown listener type is treated as non-dyn (the conservative side).
        if (!typedRegisteredAt.has(evDisplayName(key))) typedRegisteredAt.set(evDisplayName(key), locOf(node).file + "@" + locOf(node).start);
        if (!typedUnboxableAt.has(evDisplayName(key))) typedUnboxableAt.set(evDisplayName(key), locOf(node).file + "@" + locOf(node).start);
      }
    }
  }
  for (const { name, node } of metaListeners) {
    if (typedRegisteredAt.has(name) || node.arguments[1] === undefined) continue;
    let dynFlavored = false;
    let boxable = false;
    try {
      const cbCt = L.typeOf(node.arguments[1]);
      const cbT = L.mapTypeOf(cbCt) ?? dynFallbackType(L, node.arguments[1], cbCt);
      dynFlavored = cbT?.kind === "dyn" || (cbT?.kind === "func" && cbT.params.some((p) => p.kind === "dyn"));
      boxable = cbT?.kind === "func" && canBoxFuncIntoDyn(cbT, (id: string) => L.shapes.get(id), (id: string) => L.unions.get(id));
    } catch {
      dynFlavored = false;
    }
    if (!dynFlavored) {
      typedRegisteredAt.set(name, locOf(node).file + "@" + locOf(node).start);
      // A typed 'error' / meta listener: reachable by a dynamic-list emit only through its dyn box.
      if (!boxable && !typedUnboxableAt.has(name)) typedUnboxableAt.set(name, locOf(node).file + "@" + locOf(node).start);
    }
  }
  // The builtin root's own bucket (a dyn receiver, lowerDynEmitterReceiverCall,
  // resolves to it): no class emit site writes it, so it carries the
  // agreement of every emitter root that touches the name. A root whose
  // tuple is not a prefix of the longest one is a conflict at the touching
  // site, exactly as two class roots would be for one name.
  const builtinKeyPrefix = emitterRootKey(L.classes.get(RUNTIME_EMITTER_CLASS));
  const byName = new Map<string, EventSig[]>();
  for (const [k, sig] of table) {
    // The receivers of unknown class ("*") join: a dyn emit site or a dyn
    // listener reaches every instance, so its signature is one of the roots'.
    if (!k.startsWith("#") && !k.startsWith("*")) continue;
    const i = k.indexOf("\u0000");
    if (i < 0) continue;
    const n = k.slice(i + 1);
    const list = byName.get(n) ?? [];
    list.push(sig);
    byName.set(n, list);
  }
  for (const [n, sigs] of byName) {
    const bkey = `${builtinKeyPrefix}\u0000${n}`;
    if (table.has(bkey)) continue;
    const longest = sigs.reduce((a, b) => (b.tuple.length > a.tuple.length ? b : a));
    let conflict: string | null = sigs.find((x) => x.conflict !== null)?.conflict ?? null;
    for (const x of sigs) {
      if (conflict !== null) break;
      if (x.tuple.length > longest.tuple.length) conflict = "the emitter classes disagree on the event's arity";
      else if (!x.tuple.every((t, j) => typeEquals(t, longest.tuple[j]!))) {
        conflict = "the emitter classes disagree on the event's argument types";
      }
    }
    table.set(bkey, {
      tuple: longest.tuple,
      fromEmit: sigs.some((x) => x.fromEmit),
      conflict,
      dynListener: sigs.some((x) => x.dynListener),
      listened: false,
      typedRegisteredAt: null,
      typedUnboxableAt: null,
    });
  }
  // The listened flag covers the builtin bucket too, so it is set last.
  for (const [key, sig] of table) {
    sig.listened = listenedNames.has(evDisplayName(key));
    sig.typedRegisteredAt = typedRegisteredAt.get(evDisplayName(key)) ?? null;
    sig.typedUnboxableAt = typedUnboxableAt.get(evDisplayName(key)) ?? null;
  }
  holder.emitterEventTable = table;
  holder.emitterRegistrations = { names: registered, keys: registeredKeys, opaque: opaqueRegistration, opaqueAt, emitted: emittedNames };
  return table;
}

/** The registration set, forcing the scan if it has not run. */
function emitterRegistrations(L: Lowerer): EmitterRegistrations {
  emitterEvents(L);
  return (L as unknown as { emitterRegistrations?: EmitterRegistrations }).emitterRegistrations ??
    { names: new Set<string>(), keys: new Set<string>(), opaque: true, opaqueAt: null, emitted: new Set<string>() };
}

/** The compile-time event name of the first argument, or a pointed fence
 * (string-literal TYPE, so const bindings and literal unions of one
 * member count — the staticHeaderKeyOf stance). */
function eventNameOf(L: Lowerer, member: string, arg: ts.Expression): string {
  const t = L.typeOf(arg);
  if (t.isStringLiteralType()) return t.value;
  L.noLowering(
    `${member} with a non-literal event name`,
    arg,
    "event names must be compile-time string literals (each event's argument tuple is unified statically; symbol names have no lowering)",
  );
}

/** The closed set of string values an event-name identifier can take, when the
 * program proves it: a `const` loop binding of `for (const e of [...])` over an
 * array literal whose elements are all string literals. A const loop binding
 * is one value per iteration and is never reassigned, so the set is exact.
 * Null for anything else (including an empty array: the loop body never runs,
 * so no name is provably in use). */
function loopLiteralNamesOf(L: Lowerer, e: ts.Expression): string[] | null {
  let x = e;
  while (ts.isParenthesizedExpression(x)) x = x.expression;
  if (!ts.isIdentifier(x)) return null;
  const sym = L.resolveValueSymbol(x);
  if (!sym) return null;
  const decls = L.checker.declarationsOf(sym);
  if (decls.length !== 1) return null;
  const d = decls[0]!;
  if (!ts.isVariableDeclaration(d) || !ts.isIdentifier(d.name)) return null;
  const list = d.parent;
  if (!ts.isVariableDeclarationList(list) || (list.flags & ts.NodeFlags.Const) === 0) return null;
  const stmt = list.parent;
  if (!ts.isForOfStatement(stmt) || stmt.initializer !== list) return null;
  let it: ts.Expression = stmt.expression;
  while (ts.isParenthesizedExpression(it)) it = it.expression;
  if (!ts.isArrayLiteralExpression(it) || it.elements.length === 0) return null;
  const out = new Set<string>();
  for (const el of it.elements) {
    if (!ts.isStringLiteralLike(el)) return null;
    out.add(el.text);
  }
  return [...out];
}

const strLit = (value: string, loc: SrcLoc): IrExpr => ({ kind: "strLit", value, type: STRING, loc });
const boolLit = (value: boolean, loc: SrcLoc): IrExpr => ({ kind: "boolLit", value, type: BOOL, loc });

/** The event's unified tuple, with conflicts reported at this site. */
function tupleOf(L: Lowerer, table: Map<string, EventSig>, key: string, blame: ts.Node): IrType[] {
  const sig = sigAt(table, key);
  if (!sig) return [];
  if (sig.conflict) {
    L.noLowering(
      `the event '${evDisplayName(key)}' with conflicting argument types`,
      blame,
      `every emit site and listener of one event name must agree on one argument tuple — ${sig.conflict}`,
    );
  }
  return sig.tuple;
}

/** True when every declaration behind `sym` is a plain PARAMETER — the one
 * binding whose read can neither throw nor run an initializer, because it
 * is bound before the body it is read in. */
function bindsAParameter(L: Lowerer, sym: ts.Symbol | undefined): boolean {
  if (!sym) return false;
  let decls: readonly ts.Node[];
  try {
    decls = L.checker.declarationsOf(sym);
  } catch {
    return false;
  }
  return decls.length > 0 && decls.every((d) => ts.isParameter(d) && ts.isIdentifier(d.name));
}

/** True when producing `e`'s value is UNOBSERVABLE beyond the value: it
 * reads a parameter or a literal and may build a fresh literal aggregate
 * out of those, and that is all. No call, no getter, no `new`, no spread
 * (which iterates, and iteration is a call), no computed key (whose
 * `toString` is a call), no accessor or method member, no bare
 * non-parameter identifier (a read above a `let` is a TDZ throw Node WOULD
 * serve — the dead-binding rule's own carve-out, sideEffectFreeValueExpr).
 *
 * This is what lets the no-op below DROP an argument rather than lower it,
 * which is the whole point: the arguments of the sites this rescues are
 * typically the reason the site could not lower at all. */
function inertEmitArg(L: Lowerer, e: ts.Expression): boolean {
  let v = e;
  for (;;) {
    if (ts.isParenthesizedExpression(v) || ts.isAsExpression(v) || ts.isTypeAssertion(v) ||
        ts.isNonNullExpression(v) || ts.isSatisfiesExpression(v)) {
      v = v.expression;
      continue;
    }
    break;
  }
  if (ts.isLiteralExpression(v)) return true;
  if (v.kind === ts.SyntaxKind.NullKeyword || v.kind === ts.SyntaxKind.TrueKeyword ||
      v.kind === ts.SyntaxKind.FalseKeyword || v.kind === ts.SyntaxKind.ThisKeyword) {
    return true;
  }
  if (ts.isIdentifier(v)) {
    if (v.text === "undefined") return true;
    // PARAMETERS only. A parameter is bound before the body runs, so its
    // read can neither throw nor observe an initializer.
    return bindsAParameter(L, L.checker.getSymbolAtLocation(v));
  }
  if (ts.isObjectLiteralExpression(v)) {
    return v.properties.every((p) => {
      // A shorthand's NAME resolves to the property being built, never to
      // the binding being read — the value symbol is a separate question.
      if (ts.isShorthandPropertyAssignment(p)) {
        return bindsAParameter(L, L.checker.getShorthandAssignmentValueSymbol(p));
      }
      if (!ts.isPropertyAssignment(p)) return false; // spread, accessor, method
      if (ts.isComputedPropertyName(p.name)) return false;
      return inertEmitArg(L, p.initializer);
    });
  }
  if (ts.isArrayLiteralExpression(v)) {
    return v.elements.every((el) => !ts.isSpreadElement(el) && inertEmitArg(L, el));
  }
  return false;
}

/** An emit nobody is listening to reads none of its arguments, but it has already built them. True when the emit can be
 * put behind a listener count with nothing observable moving: the receiver and the payload are inert (no call, getter or
 * throwing read, inertEmitArg), so skipping or evaluating them is the same program and nothing can register a listener
 * between the count and the emit; and at least one payload is a literal aggregate, so there is something to save.
 * `error` is never skipped: unheard, it throws its argument. */
function unheardEmitIsSkippable(
  L: Lowerer, name: string, receiver: ts.Expression, args: ts.NodeArray<ts.Expression>,
): boolean {
  if (name === "error") return false;
  if (receiver.kind !== ts.SyntaxKind.SuperKeyword && !inertEmitArg(L, receiver)) return false;
  let builds = false;
  for (const a of args.slice(1)) {
    if (!inertEmitArg(L, a)) return false;
    let v: ts.Expression = a;
    while (ts.isParenthesizedExpression(v)) v = v.expression;
    if (ts.isObjectLiteralExpression(v) || ts.isArrayLiteralExpression(v)) builds = true;
  }
  return builds;
}

/** The dynCheck adapter this body replaces converts a plain copy, with no origin recorded. Recording one here would turn a
 * listener's write into such a copy from silently lost (sonnet-queue) into an uncaught refusal, and a speed repair changes
 * no behaviour. */
function crossAsTheAdapterDoes(node: unknown): void {
  if (node === null || typeof node !== "object") return;
  if ((node as { kind?: unknown }).kind === "dynFrom") (node as { noOrigin?: true }).noOrigin = true;
  for (const child of Object.values(node)) crossAsTheAdapterDoes(child);
}

/** The first class in `info`'s hierarchy — ancestors and descendants both
 * — whose emit override is NOT a pure `return super.emit(event, ...args)`
 * forwarder, or null when every one of them is (or there are none). */
function nonForwardingEmitOverride(info: ClassInfo): ClassInfo | null {
  const opaque = (c: ClassInfo): boolean =>
    c.emitOverride !== undefined && superDelegationReason(c.emitOverride.decl, "emit") !== null;
  for (let c: ClassInfo | null = info; c; c = c.base) {
    if (opaque(c)) return c;
  }
  const below: ClassInfo[] = [];
  collectEmitOverridesBelow(info, below);
  for (const c of below) {
    if (opaque(c)) return c;
  }
  return null;
}

/** `emit(name, ...)` of an event the program NEVER registers a listener
 * for, on a receiver whose hierarchy declares no emit override: the
 * runtime call would find an empty bucket, do nothing, and answer false.
 * So `false` is what this returns, with the receiver and the payload
 * dropped — Node's exact semantics for an unobserved event.
 *
 * This is the rule `boundEmitDispatcher`'s fallthrough already runs on
 * ("named by no emit and no listener in the whole program: emitting it is
 * a no-op"), moved to the DIRECT call — with one correction that shape did
 * not need. There, the key came from the slot's own constraint and absence
 * from the event table meant absence from the program. Here it does not:
 * an event's table entry is also missing when every site that touched it
 * had a type that did not map. So the question is asked of the syntactic
 * REGISTRATION set, never of the table.
 *
 * Claimed only as a RESCUE — at the point the site would otherwise fence.
 * A site that already lowers keeps its real `emitter.emit` call, so this
 * can only ever remove a trap, never rewrite working code.
 *
 * Null when any part of that does not hold; the caller then raises the
 * diagnostic it was going to raise. */
function listenerlessEmitNoop(
  L: Lowerer,
  info: ClassInfo,
  name: string,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
  superRecv: { thisRef: IrExpr; cls: ClassInfo } | undefined,
  loc: SrcLoc,
): IrExpr | null {
  const why = (r: string): null => {
    if (process.env["SCRIPTC_NOOPEMIT_WHY"] !== undefined) console.error(`[noopemit] '${name}': ${r}`);
    return null;
  };
  if (superRecv !== undefined) return why("super.emit forwards up the prototype chain");
  const reg = emitterRegistrations(L);
  if (reg.opaque) return why(`a registration names its event opaquely (${reg.opaqueAt ?? "?"})`);
  // Per receiver root: a listener for this name on ANOTHER emitter class does
  // not reach this receiver's registry (the table is keyed by class).
  // The builtin root is what a dyn receiver resolves to (lowerDynEmitterReceiverCall):
  // its instances can be of ANY emitter class, so every root's registrations count.
  const sameName = (k: string): boolean => k.endsWith(`\u0000${name}`);
  const reaches = info.builtinEmitter === true
    ? [...reg.keys].some(sameName) || reg.keys.has(name)
    : reg.keys.has(evTableKey(info, name)) || reg.keys.has(evTableKey(undefined, name));
  if (reaches) {
    return why("this receiver's class (or a receiver of unknown class) registers a listener for it");
  }
  // An emit OVERRIDE may carry a body of its own (emitOverrideShapeReason
  // constrains only the rest parameter's forwarding), so skipping the call
  // would skip that body. The type-only forwarder — `return
  // super.emit(event, ...args)`, which is what every typed-events class
  // writes — does nothing but forward, so it alone is skippable. Both
  // directions of the hierarchy are checked: descendants intercept through
  // the vtable, ancestors through the super chain.
  const opaqueOverride = nonForwardingEmitOverride(info);
  if (opaqueOverride !== null) return why(`'${opaqueOverride.def.name}' overrides emit with a body of its own`);
  // Everything this site would have evaluated is dropped, so everything it
  // would have evaluated must be inert. The receiver is held to the two
  // spellings that cannot even be a getter read.
  const recvExpr = access.expression;
  if (recvExpr.kind !== ts.SyntaxKind.ThisKeyword && !ts.isIdentifier(recvExpr)) {
    return why("the receiver is not a plain read");
  }
  for (let i = 1; i < call.arguments.length; i++) {
    if (!inertEmitArg(L, call.arguments[i]!)) return why(`argument ${i - 1} must be evaluated`);
  }
  if (process.env["SCRIPTC_NOOPEMIT_WHY"] !== undefined) console.error(`[noopemit] NOOP '${name}'`);
  return boolLit(false, loc);
}

/** How a listener argument is dyn-flavored: "dyn" for a checked-dynamic
 * VALUE (a mustCall wrapper, a listener that rode an untyped binding),
 * "func" for a function whose parameters include dyn (the JS lane's
 * unannotated listeners — their checker type is any). Null for everything
 * else (the static path, with its own diagnostics). */
function dynListenerFlavor(L: Lowerer, node: ts.Expression): "dyn" | "func" | null {
  let t: IrType | null;
  try {
    const ct = L.typeOf(node);
    // The JS declaration fallback is what the EXPRESSION lowering applies
    // to inference residue (an inline `(a) => {}` maps null as a checker
    // type but lowers as a dyn-parameter function) — classify by the same
    // rule, so the flavor always matches what lowerExpr will produce.
    t = L.mapTypeOf(ct) ?? dynFallbackType(L, node, ct);
  } catch {
    return null;
  }
  if (t?.kind === "dyn") return "dyn";
  if (t?.kind === "func") return t.params.some((p) => p.kind === "dyn") ? "func" : null;
  // A statically-known NON-function listener (a literal number, a record,
  // null): route it through the dyn path too — the registration helper's
  // checkListener throws Node's exact ERR_INVALID_ARG_TYPE TypeError
  // (the TS lane never reaches this: tsc rejects the argument first).
  if (t && t.kind !== "jsval" && (isUnitType(t) || canConvertToDyn(t, (id) => L.shapes.get(id), (id) => L.unions.get(id)))) {
    return "dyn";
  }
  return null;
}

/** True when a META listener (newListener/removeListener registration) reads nothing
 * but its event name: a listener literal (or a const-bound one) with at most one
 * parameter and no `arguments`. Only such a listener can take the static path; any
 * other one takes the dyn path, where the runtime hands it the listener box as
 * Node's second argument. */
function metaListenerReadsOnlyName(L: Lowerer, cbNode: ts.Expression): boolean {
  let n: ts.Expression = cbNode;
  while (ts.isParenthesizedExpression(n)) n = n.expression;
  // A named listener (`const onRemove = function (name) {...}`): its
  // declaration is the function to read. Only a const binding is a fixed
  // function; a parameter or a let may hold anything.
  if (ts.isIdentifier(n)) {
    const sym = L.checker.getSymbolAtLocation(n);
    const decl = sym ? L.checker.valueDeclarationOf(sym) : undefined;
    if (decl === undefined || !ts.isVariableDeclaration(decl) || decl.initializer === undefined ||
        !ts.isVariableDeclarationList(decl.parent) || (decl.parent.flags & ts.NodeFlags.Const) === 0) {
      return false;
    }
    let init: ts.Expression = decl.initializer;
    while (ts.isParenthesizedExpression(init)) init = init.expression;
    n = init;
  }
  if (!(ts.isArrowFunction(n) || ts.isFunctionExpression(n))) return false;
  if (n.parameters.length > 1 || n.parameters.some((p) => p.dotDotDotToken !== undefined)) return false;
  let usesArguments = false;
  ts.walkPreorder(n.body, (x) => {
    // a nested non-arrow function has an `arguments` of its own
    if (ts.isFunctionExpression(x) || ts.isFunctionDeclaration(x) || ts.isMethodDeclaration(x) || ts.isGetAccessorDeclaration(x) || ts.isSetAccessorDeclaration(x) || ts.isConstructorDeclaration(x)) return "skip";
    if (ts.isIdentifier(x) && x.text === "arguments") usesArguments = true;
    return undefined;
  });
  return !usesArguments;
}

const META_OBSERVER_CACHE = new WeakMap<ts.Program, boolean>();
/** True when some registration in the program hands a META listener more than its
 * event name (a second parameter, `arguments`, or a listener the syntax cannot read
 * as name-only). Such an observer receives each registered listener FUNCTION, so in
 * this program every registration takes the dyn path, which carries the box.
 * Computed once per program. */
/** Whether any chunk a stream in this program can emit may be a non-Buffer:
 * objectMode (a literal key, a non-literal options argument, Readable.from,
 * a stream subclass's super(options)), an encoding (setEncoding, an
 * `encoding` key, createReadStream with a string). Conservative over the
 * program's own sources, node_modules included. When false, every chunk is
 * a Buffer and a Buffer-typed 'data' listener is exact as written. */
const NONBUF_CHUNK_CACHE = new WeakMap<ts.Program, boolean>();
const NONBUF_KEYS = new Set(["objectMode", "readableObjectMode", "writableObjectMode", "encoding"]);
const STREAM_CLASSES = new Set(["Readable", "Duplex", "Transform", "PassThrough"]);
function calleeNameOf(e: ts.Expression): string | null {
  if (ts.isIdentifier(e)) return e.text;
  if (ts.isPropertyAccessExpression(e)) return e.name.text;
  return null;
}
function programMayCarryNonBufferChunks(L: Lowerer): boolean {
  const cached = NONBUF_CHUNK_CACHE.get(L.program);
  if (cached !== undefined) return cached;
  let found = false;
  const isLiteral = (a: ts.Expression | undefined): boolean => a !== undefined && ts.isObjectLiteralExpression(a);
  const inStreamSubclass = (n: ts.Node): boolean => {
    for (let c: ts.Node | undefined = n.parent; c !== undefined; c = c.parent) {
      if (ts.isClassDeclaration(c) || ts.isClassExpression(c)) {
        return (c.heritageClauses ?? []).some((h: ts.HeritageClause) => h.types.some((t) => {
          const nm = calleeNameOf(t.expression);
          return nm !== null && STREAM_CLASSES.has(nm);
        }));
      }
    }
    return false;
  };
  const visit = (n: ts.Node): void => {
    if (found) return;
    if (ts.isCallExpression(n)) {
      const nm = calleeNameOf(n.expression);
      if (nm === "setEncoding") found = true;
      else if (nm === "createReadStream" && n.arguments.some((a) => ts.isStringLiteralLike(a))) found = true;
      else if (nm === "from" && ts.isPropertyAccessExpression(n.expression) &&
          calleeNameOf(n.expression.expression) === "Readable") found = true;
      else if (n.expression.kind === ts.SyntaxKind.SuperKeyword && n.arguments.length > 0 &&
          !isLiteral(n.arguments[0]) && inStreamSubclass(n)) found = true;
    } else if (ts.isNewExpression(n)) {
      const nm = calleeNameOf(n.expression);
      if (nm !== null && STREAM_CLASSES.has(nm) && n.arguments !== undefined && n.arguments.length > 0 &&
          !isLiteral(n.arguments[0])) found = true;
    } else if (ts.isPropertyAssignment(n) || ts.isShorthandPropertyAssignment(n) || ts.isMethodDeclaration(n) ||
        ts.isGetAccessorDeclaration(n) || ts.isSetAccessorDeclaration(n)) {
      const nm = n.name;
      if (nm !== undefined && (ts.isIdentifier(nm) || ts.isStringLiteralLike(nm)) && NONBUF_KEYS.has(nm.text)) found = true;
    } else if (ts.isPropertyAccessExpression(n) && NONBUF_KEYS.has(n.name.text)) {
      found = true;
    }
    if (!found) ts.forEachChild(n, visit);
  };
  for (const sf of L.program.getSourceFiles()) {
    if (sf.isDeclarationFile) continue;
    visit(sf);
    if (found) break;
  }
  NONBUF_CHUNK_CACHE.set(L.program, found);
  return found;
}

/** A 'data' listener whose chunk parameter is typed Buffer or string, on a
 * program that may carry a non-Buffer chunk (or any string-typed listener):
 * it registers checked-dynamic, so it receives exactly the value Node passes. */
function dataListenerNeedsDyn(L: Lowerer, node: ts.Expression): boolean {
  if (dynListenerFlavor(L, node) !== null) return false;
  let t: IrType | null;
  try {
    t = L.mapTypeOf(L.typeOf(node));
  } catch {
    return false;
  }
  if (t?.kind !== "func") return false;
  const p = t.params[0];
  if (p === undefined) return false;
  if (p.kind === "string") return true;
  if (p.kind === "bytes" && p.elem === "u8") return programMayCarryNonBufferChunks(L);
  return false;
}

function programObservesMetaArgs(L: Lowerer): boolean {
  const cached = META_OBSERVER_CACHE.get(L.program);
  if (cached !== undefined) return cached;
  let found = false;
  const visit = (n: ts.Node): void => {
    if (found) return;
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) &&
        REGISTER_MEMBERS.has(n.expression.name.text) && n.arguments.length >= 2 &&
        ts.isStringLiteralLike(n.arguments[0]!) && META_EVENTS.has(n.arguments[0].text) &&
        !metaListenerReadsOnlyName(L, n.arguments[1]!)) {
      found = true;
      return;
    }
    ts.forEachChild(n, visit);
  };
  for (const sf of L.program.getSourceFiles()) {
    if (sf.isDeclarationFile) continue;
    visit(sf);
    if (found) break;
  }
  META_OBSERVER_CACHE.set(L.program, found);
  return found;
}

/** A dyn-flavored listener registration/removal (the JS lane's unannotated
 * listeners, and mustCall-style wrapped ones): the listener registers as a
 * checked-dynamic value through an interned helper —
 *
 *   %emitter.onDyn.<n>(recv, name, cb, once, prepend) {
 *     emitter.checkListener(cb);          // Node's ERR_INVALID_ARG_TYPE
 *     const a: (tuple) => void = cb;      // dynCheck: the boxing adapter
 *     return emitter.onDyn(recv, name, cb, a, once, prepend);
 *   }
 *
 * The dynCheck adapter boxes each emitted tuple argument to dyn and calls
 * the original through the checked-dynamic call machinery — JS-exact
 * arity (parameters past the tuple read undefined, extra arguments are
 * ignored). The runtime entry registers the ADAPTER for dispatch but
 * keeps the ORIGINAL (the dyn box's underlying closure) as the entry's
 * identity, so off/removeListener and listenerCount(name, fn) match it.
 * The helper shape exists because cb must evaluate ONCE and feed both
 * roles. Fenced honestly: tuple positions that cannot box to dyn (class
 * payloads — 'error' events), and the meta events (Node passes the
 * listener FUNCTION second, which has no dyn conversion — a dyn listener
 * reading it would see undefined). */
/** The dyn-parameter instance of a top-level listener declaration whose
 * first parameter is typed (not dyn): the same body, lowered with that
 * parameter as checked-dynamic. Cached per declaration; null when no
 * instance is needed (the parameter is already dyn). */
function errDynCloneOf(L: Lowerer, decl: ts.FunctionDeclaration, loc: SrcLoc): { fnName: string; type: IrType } | null {
  const cached = L.errDynClones.get(decl);
  if (cached) return cached;
  const sym = declSymbolOf(L, decl);
  const sig = sym ? L.fnSigsBySymbol.get(sym) : undefined;
  if (!sig) L.noLowering(`'error' listener '${decl.name?.text ?? "?"}' with no signature`, decl);
  const p0 = sig.params[0];
  if (p0 === undefined || p0.type.kind === "dyn") return null;
  const fnName = `${sig.name}%errDyn`;
  const params = sig.params.map((p, i) => (i === 0 ? { ...p, type: DYN } : p));
  const cloneSig: FnSig = { ...sig, name: fnName, params };
  const type = funcOf(params.map((p) => p.type), sig.returnType);
  const undo = L.dynParamsOf(decl, true);
  const prevSink = L.diagSink;
  L.diagSink = null; // the clone is cached: its refusals are not a probe's to discard
  let fn: IrFunction | null;
  try {
    fn = lowerFunction(L, decl, cloneSig);
  } finally {
    L.diagSink = prevSink;
    for (const u of undo) {
      L.chainNarrowedType.delete(u);
      if (ts.isParameter(u)) L.paramIrOverrides.delete(u);
    }
  }
  if (fn === null) L.noLowering(`'error' listener '${decl.name?.text ?? "?"}' whose body the compiler cannot lower`, decl);
  L.liftedFns.push(fn!);
  const rec = { fnName, type };
  L.errDynClones.set(decl, rec);
  void loc;
  return rec;
}

function lowerDynListenerCall(
  L: Lowerer,
  member: string,
  name: string,
  tuple: IrType[],
  receiver: IrExpr,
  cbNode: ts.Expression,
  flavor: "dyn" | "func",
  registering: boolean,
  once: boolean,
  prepend: boolean,
  loc: SrcLoc,
  /** Stream 'data': the adapter registers through emitter.onDataDyn so
   * the backend emits the two-slot DATA thunk (box by runtime tag); the
   * tuple is [DYN] — the adapter passes the boxed chunk through. */
  streamData: boolean,
): IrExpr {
  // A listener LITERAL that declares at most the event name cannot observe the
  // second argument Node passes (the listener function), so there is nothing to
  // convert: mysql2's inheritEvents registers `(eventName) => {...}`.
  // Only a REGISTRATION hands the meta listener its second argument (Node's
  // listener FUNCTION); a removal matches the listener by identity and fires
  // nothing into it. A listener that reads more than the name takes the event
  // tuple [string, dyn]: the runtime's meta emit (scr_ee_emit_meta) passes the
  // event name and the registered listener's own dyn box, and the dyn adapter
  // forwards both to the listener as its two arguments.
  if (registering && META_EVENTS.has(name) && !metaListenerReadsOnlyName(L, cbNode)) {
    tuple = [STRING, DYN];
  }
  const getRecord = (id: string) => L.shapes.get(id);
  const getUnion = (id: string) => L.unions.get(id);
  for (let i = 0; i < tuple.length; i++) {
    const p = tuple[i]!;
    if (p.kind !== "dyn" && !canConvertToDyn(p, getRecord, getUnion)) {
      L.noLowering(
        `'${member}' of '${name}' with a checked-dynamic listener`,
        cbNode,
        `the event's argument ${i} is '${L.fmt(p)}', which cannot box into a dynamic value — annotate the listener's parameters with the emitted types`,
      );
    }
  }
  let cbDyn: IrExpr;
  if (flavor === "dyn") {
    const v = L.lowerExpr(cbNode);
    if (v.type.kind === "dyn") {
      cbDyn = v;
    } else if (v.kind === "unitLit" || canConvertToDyn(v.type, getRecord, getUnion)) {
      // A non-dyn residue the classification saw as dynamic (a literal
      // null/undefined listener, a convertible scalar): box it — the
      // checkListener call answers with Node's exact TypeError.
      cbDyn = { kind: "dynFrom", value: v, type: DYN, loc };
    } else {
      L.noLowering(`'${member}' with a non-function listener`, cbNode);
    }
  } else {
    let cb = L.lowerExpr(cbNode);
    // A `let onError;` assigned its arrow later is an undefined-armed union
    // in the lowered slot; tsc narrowed this occurrence to the function.
    if (cb.type.kind === "union") cb = L.maybeNarrow(cb, cbNode);
    if (cb.type.kind === "dyn") {
      // The slot lowered checked-dynamic (`let onError;` assigned an arrow
      // later): the registry keeps the box itself as the entry's identity.
      cbDyn = cb;
    } else {
      if (cb.type.kind !== "func" || !canBoxFuncIntoDyn(cb.type, getRecord, getUnion)) {
        L.noLowering(
          `'${member}' with a listener of this signature`,
          cbNode,
          "a checked-dynamic listener's own parameters and return must box across the dynamic boundary",
        );
      }
      cbDyn = { kind: "dynFrom", value: cb, type: DYN, loc };
    }
  }
  const typed = registering && !streamData ? typedForwarderBody(L, cbNode, tuple) : null;
  return dynListenerRegistration(L, tuple, receiver, name, cbDyn, registering, once, prepend, streamData, loc, typed);
}

/** The second body of a FORWARDER, `(a, b) => this.emit('x', { a, b })`, with the channel's own types for `a` and `b`.
 * The listener's parameters are `any` only because nothing annotated them; the channel knows what arrives. Through the
 * dynCheck adapter every record is converted on the way in, and a converted record keeps that dynamic object for as long
 * as it lives, even when the forwarded event has no listener. This body receives the static values and converts them
 * only where the inner emit is heard (unheardEmitIsSkippable). Only forwarding is accepted: a parameter appears once, as
 * a property of the literal, so it is never read, written or compared at its static type. Null when the listener is
 * anything else, or nothing in the tuple is worth it. */
function typedForwarderBody(L: Lowerer, cbNode: ts.Expression, tuple: IrType[]): IrExpr | null {
  let v: ts.Expression = cbNode;
  while (ts.isParenthesizedExpression(v)) v = v.expression;
  if (!ts.isArrowFunction(v) || v.modifiers?.length || v.parameters.length !== tuple.length) return null;
  if (!tuple.some((t) => t.kind === "record" || t.kind === "array")) return null;
  const params = v.parameters;
  if (!params.every((p) => ts.isIdentifier(p.name) && !p.type && !p.initializer && !p.dotDotDotToken && !p.questionToken)) {
    return null;
  }
  let body: ts.Node = v.body;
  if (ts.isBlock(body)) {
    const only = body.statements.length === 1 ? body.statements[0]! : null;
    if (only === null || !ts.isExpressionStatement(only)) return null;
    body = only.expression;
  }
  if (!ts.isCallExpression(body) || body.arguments.length !== 2) return null;
  const callee = body.expression;
  if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== "emit" ||
      callee.expression.kind !== ts.SyntaxKind.ThisKeyword) return null;
  const [event, payload] = [body.arguments[0]!, body.arguments[1]!];
  if (!ts.isStringLiteralLike(event) || event.text === "error" || !ts.isObjectLiteralExpression(payload)) return null;
  const unused = new Set(params.map((p) => L.checker.getSymbolAtLocation(p.name)));
  for (const prop of payload.properties) {
    let used: ts.Symbol | undefined;
    if (ts.isShorthandPropertyAssignment(prop)) used = L.checker.getShorthandAssignmentValueSymbol(prop);
    else if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name) && ts.isIdentifier(prop.initializer)) {
      used = L.checker.getSymbolAtLocation(prop.initializer);
    }
    if (used === undefined || !unused.delete(used)) return null;
  }
  params.forEach((p, i) => L.paramIrOverrides.set(p, tuple[i]!));
  const lifted = L.liftedFns.length;
  let fn: IrExpr;
  try {
    fn = L.lowerExpr(v);
  } finally {
    for (const p of params) L.paramIrOverrides.delete(p);
  }
  for (const made of L.liftedFns.slice(lifted)) crossAsTheAdapterDoes(made);
  return fn.type.kind === "func" && typeKey(fn.type) === typeKey({ kind: "func", params: tuple, ret: VOID }) ? fn : null;
}

/** The registration itself, once the listener is a DYN value: the interned
 * `%emitter.onDyn.<n>` / `%emitter.offDyn.<n>` helper and the call to it.
 *
 * Split out of `lowerDynListenerCall` because the bound-SUBSCRIBE dispatcher
 * needs exactly this and has no `ts.Expression` to hand it — its listener
 * arrives as an IR value narrowed out of the slot's union. Everything the
 * shape relies on is unchanged: cb evaluates ONCE and feeds both roles (the
 * dynCheck adapter emit invokes, and the dyn box the registry keeps as the
 * entry's IDENTITY, which is what off/removeListener and
 * listenerCount(name, fn) match on). */
function dynListenerRegistration(
  L: Lowerer,
  tuple: IrType[],
  receiver: IrExpr,
  name: string | IrExpr,
  cbDyn: IrExpr,
  registering: boolean,
  once: boolean,
  prepend: boolean,
  streamData: boolean,
  loc: SrcLoc,
  /** The listener's own body at the tuple's types (typedForwarderBody): registered where the adapter would be. */
  typed: IrExpr | null = null,
): IrExpr {
  const recvT = receiver.type;
  const adapterT: IrType = { kind: "func", params: tuple, ret: VOID };
  const onFn = streamData ? "emitter.onDataDyn" as const : "emitter.onDyn" as const;
  const key = registering
    ? `${onFn}:${typeKey(recvT)}:${typeKey(adapterT)}${typed ? ":typed" : ""}`
    : `emitter.offDyn:${typeKey(recvT)}`;
  const existing = L.arrHofHelpers.get(key);
  let helper = existing;
  if (!helper) {
    helper = `%emitter.${registering ? "onDyn" : "offDyn"}.${L.arrHofHelpers.size}`;
    L.arrHofHelpers.set(key, helper);
    const ref = (localId: string, type: IrType): IrExpr => ({ kind: "varRef", localId, type, loc });
    const check: IrStmt = {
      kind: "exprStmt",
      expr: { kind: "libCall", fn: "emitter.checkListener", args: [ref("cb.0", DYN)], type: VOID, loc },
      loc,
    };
    const params = [
      { localId: "r.0", name: "r", type: recvT },
      { localId: "n.0", name: "n", type: STRING },
      { localId: "cb.0", name: "cb", type: DYN },
      ...(registering
        ? [
            { localId: "o.0", name: "o", type: BOOL },
            { localId: "p.0", name: "p", type: BOOL },
          ]
        : []),
    ];
    const locals = params.map((p) => ({ id: p.localId, name: p.name, type: p.type, mutable: false }));
    let body: IrStmt[];
    if (registering) {
      locals.push({ id: "a.0", name: "a", type: adapterT, mutable: false });
      if (typed) params.push({ localId: "a.0", name: "a", type: adapterT });
      const adapt: IrStmt = { kind: "varDecl", localId: "a.0", init: { kind: "dynCheck", value: ref("cb.0", DYN), type: adapterT, loc }, loc };
      body = [
        check,
        ...(typed ? [] : [adapt]),
        {
          kind: "return",
          value: {
            kind: "libCall",
            fn: onFn,
            args: [ref("r.0", recvT), ref("n.0", STRING), ref("cb.0", DYN), ref("a.0", adapterT), ref("o.0", BOOL), ref("p.0", BOOL)],
            type: recvT,
            loc,
          },
          loc,
        },
      ];
    } else {
      body = [
        check,
        {
          kind: "return",
          value: {
            kind: "libCall",
            fn: "emitter.offDyn",
            args: [ref("r.0", recvT), ref("n.0", STRING), ref("cb.0", DYN)],
            type: recvT,
            loc,
          },
          loc,
        },
      ];
    }
    L.liftedFns.push({ name: helper, params, returnType: recvT, locals, body, loc });
  }
  const nameExpr = typeof name === "string" ? strLit(name, loc) : name;
  return {
    kind: "call",
    callee: helper,
    args: registering
      ? [receiver, nameExpr, cbDyn, boolLit(once, loc), boolLit(prepend, loc), ...(typed ? [typed] : [])]
      : [receiver, nameExpr, cbDyn],
    type: recvT,
    loc,
  };
}

/** The by-NAME registration of a dyn-held emitter, for the runtime's EventEmitter view: `%eeReg` rows.
 *
 * `x.on(name, fn)` written as a direct call on a dyn receiver is lowered at the call site, where the event's
 * argument tuple is known (lowerDynEmitterReceiverCall). The same registration reached any other way (the member
 * read as a value, `x.on.call(x, ...)`, a bound `on`, `x[k](...)` with a run-time key) has no call site, so the runtime
 * asks the instance's class table for the `%eeReg` row instead: `(mode, name, fn)` over the program's closed set of
 * event names, each arm being the very registration the call-site arm lowers (dynListenerRegistration over the
 * event's tuple). A name nothing in the program emits registers with the empty tuple (it can never be invoked
 * statically). `mode` is one of on, once, prependListener, prependOnceListener. The row lives on the runtime emitter
 * class (so every subclass inherits it through the flattened table) and, for a class grafted with the emitter API,
 * on a wrapper that hands over its hidden emitter. Returns the functions to add to the module. */
/** The tuple one emitter root pushes for `name`, or null when that root never names the event. */
function rootTupleAt(L: Lowerer, info: ClassInfo, name: string): IrType[] | null {
  const sig = sigAt(emitterEvents(L), evTableKey(info, name));
  return sig === undefined || sig.conflict !== null ? null : sig.tuple;
}

/** The topmost program class of each emitter root (the class its event table keys name). */
function emitterRootClasses(L: Lowerer): ClassInfo[] {
  return [...L.classes.values()].filter((c) => c.builtinEmitter !== true && c.base !== null && c.base.builtinEmitter === true);
}

/** Whether some emitter root pushes another tuple for `name` than the runtime class's own bucket, which is what a
 * receiver of unknown class registers by. An adapter built from that bucket would read arguments the emit never
 * passed, so such a registration takes the instance's own `%eeReg` row. */
export function emitterRootsDisagree(L: Lowerer, name: string): boolean {
  const bInfo = L.classes.get(RUNTIME_EMITTER_CLASS);
  if (bInfo === undefined || name === "error" || META_EVENTS.has(name)) return false;
  const shared = rootTupleAt(L, bInfo, name) ?? [];
  return emitterRootClasses(L).some((c) => {
    if (streamForcedTuple(L, c, name) !== null) return false;
    const own = rootTupleAt(L, c, name);
    return own !== null && (own.length !== shared.length || !own.every((t, i) => typeEquals(t, shared[i]!)));
  });
}

export function synthEeRegFns(L: Lowerer, graftedClasses: ClassInfo[], loc: SrcLoc): IrFunction[] {
  const bInfo = L.classes.get(RUNTIME_EMITTER_CLASS);
  if (bInfo === undefined) return [];
  const table = emitterEvents(L);
  const emT: IrType = { kind: "object", className: RUNTIME_EMITTER_CLASS };
  const ref = (localId: string, type: IrType): IrExpr => ({ kind: "varRef", localId, type, loc });
  const lit = (v: string): IrExpr => strLit(v, loc);
  const eq = (a: IrExpr, b: IrExpr): IrExpr => ({ kind: "strEq", negated: false, left: a, right: b, type: BOOL, loc });
  const params = [
    { localId: "r.0", name: "r", type: emT },
    { localId: "m.0", name: "m", type: STRING },
    { localId: "n.0", name: "n", type: DYN },
    { localId: "f.0", name: "f", type: DYN },
  ];
  const locals: IrLocal[] = [
    ...params.map((p) => ({ id: p.localId, name: p.name, type: p.type, mutable: false })),
    { id: "s.0", name: "s", type: STRING, mutable: false },
  ];
  const modes: { mode: string; once: boolean; prepend: boolean }[] = [
    { mode: "on", once: false, prepend: false },
    { mode: "once", once: true, prepend: false },
    { mode: "prependListener", once: false, prepend: true },
    { mode: "prependOnceListener", once: true, prepend: true },
  ];
  const regArms = (tuple: IrType[], nameExpr: IrExpr): IrStmt[] =>
    modes.map((m) => ({
      kind: "if" as const,
      cond: eq(ref("m.0", STRING), lit(m.mode)),
      then: [{
        kind: "exprStmt" as const,
        expr: dynListenerRegistration(L, tuple, ref("r.0", emT), nameExpr, ref("f.0", DYN), true, m.once, m.prepend, false, loc),
        loc,
      }],
      else_: null,
      loc,
    }));
  const regFn = (fnName: string, tupleOf: (name: string) => IrType[] | null, names: string[], otherwise: IrStmt[]): IrFunction => {
    let chain: IrStmt[] = otherwise;
    for (const name of [...names].reverse()) {
      const tuple = tupleOf(name);
      if (tuple === null) continue; // an event with conflicting tuples refuses at every static site: nothing can emit it
      chain = [{
        kind: "if",
        cond: eq(ref("s.0", STRING), lit(name)),
        then: regArms(tuple, lit(name)),
        else_: chain,
        loc,
      }];
    }
    return {
      name: fnName,
      params,
      returnType: VOID,
      locals: [...locals],
      body: [
        { kind: "varDecl", localId: "s.0", init: { kind: "libCall", fn: "dyn.toStringCoerce", args: [ref("n.0", DYN)], type: STRING, loc }, loc },
        ...chain,
      ],
      loc,
    };
  };
  const sharedTuple = (name: string): IrType[] | null => {
    const sig = sigAt(table, evTableKey(bInfo, name));
    return sig?.conflict ? null : sig?.tuple ?? [];
  };
  const sharedName = "%eeReg.shared";
  const out: IrFunction[] = [regFn(sharedName, sharedTuple, emitterEventNames(L), regArms([], ref("s.0", STRING)))];
  const rtDef = bInfo.def;
  rtDef.dynMethods = [...(rtDef.dynMethods ?? []).filter((d) => d.name !== "%eeReg"), { name: "%eeReg", fn: sharedName }];
  // A root whose own tuples differ from the shared ones registers by its own, for itself and its subclasses. It
  // carries the arms of those names only; every other name is the shared function's, handed the name already coerced
  // (a name object's toString runs once).
  const toShared: IrStmt[] = [{
    kind: "exprStmt",
    expr: {
      kind: "call",
      callee: sharedName,
      args: [ref("r.0", emT), ref("m.0", STRING), { kind: "dynFrom", value: ref("s.0", STRING), type: DYN, loc }, ref("f.0", DYN)],
      type: VOID,
      loc,
    },
    loc,
  }];
  const sameTuple = (a: IrType[] | null, b: IrType[] | null): boolean =>
    a === null || b === null ? a === b : a.length === b.length && a.every((t, i) => typeEquals(t, b[i]!));
  const differing = emitterEventNames(L).filter((n) => emitterRootsDisagree(L, n));
  for (const root of differing.length === 0 ? [] : emitterRootClasses(L)) {
    const tupleOf = (name: string): IrType[] | null =>
      streamForcedTuple(L, root, name) === null ? rootTupleAt(L, root, name) ?? sharedTuple(name) : sharedTuple(name);
    if (!differing.some((n) => rootTupleAt(L, root, n) !== null)) continue;
    const fnName = `%${root.def.name}.%eeReg.root`;
    const own = emitterEventNames(L).filter((n) => !sameTuple(tupleOf(n), sharedTuple(n)));
    out.push(regFn(fnName, tupleOf, own, toShared));
    root.def.dynMethods = [...(root.def.dynMethods ?? []).filter((d) => d.name !== "%eeReg"), { name: "%eeReg", fn: fnName }];
  }
  for (const info of graftedClasses) {
    const cn = info.def.name;
    const cT: IrType = { kind: "object", className: cn };
    const wp = [
      { localId: "t.0", name: "t", type: cT },
      { localId: "m.0", name: "m", type: STRING },
      { localId: "n.0", name: "n", type: DYN },
      { localId: "f.0", name: "f", type: DYN },
    ];
    const wname = `%${cn}.%eeReg`;
    out.push({
      name: wname,
      params: wp,
      returnType: VOID,
      locals: wp.map((p) => ({ id: p.localId, name: p.name, type: p.type, mutable: false })),
      body: [{
        kind: "exprStmt",
        expr: {
          kind: "call",
          callee: sharedName,
          args: [
            { kind: "fieldGet", obj: ref("t.0", cT), className: cn, field: EMITTER_MIXIN_FIELD_NAME, type: emT, loc },
            ref("m.0", STRING), ref("n.0", DYN), ref("f.0", DYN),
          ],
          type: VOID,
          loc,
        },
        loc,
      }],
      loc,
    });
    info.def.dynMethods = [...(info.def.dynMethods ?? []).filter((d) => d.name !== "%eeReg"), { name: "%eeReg", fn: wname }];
  }
  return out;
}

/** Every event name the program can name in an emitter call, sorted: the
 * table's names (listeners and emits on typed receivers, the builtin and
 * "*" buckets), every literal registration on any receiver, and every
 * literal emit on any receiver. A non-literal event name on an untyped
 * receiver is dispatched over this set (lowerDynEmitterReceiverCall). A
 * name outside it is never emitted anywhere in the program. */
export function emitterEventNames(L: Lowerer): string[] {
  const names = new Set<string>();
  for (const k of emitterEvents(L).keys()) names.add(evDisplayName(k));
  const regs = emitterRegistrations(L);
  for (const n of regs.names) names.add(n);
  for (const n of regs.emitted) names.add(n);
  return [...names].sort();
}

/** An EventEmitter registration, removal or count on an untyped receiver
 * whose event name is NOT one of the program's literal names
 * (emitterEventNames). No emit anywhere in the program can name it, so the
 * listener never fires; the registry still keeps it under the runtime name,
 * so listenerCount and removeListener answer exactly as Node's do. The
 * adapter takes no parameters: it is never invoked. `recv` is the lowered
 * emitter object and `nameIr` the STRING event name. */
/** `E.emit.apply(E, args)` on an emitter-rooted receiver (mysql2's inheritEvents
 * forwarder, `target.emit.apply(target, args)`): Node applies `emit` to a
 * RUNTIME argument list, whose first element is the event name. The runtime
 * calls each listener's original checked-dynamic function with the full list.
 * A typed listener on a reachable event cannot take a dynamic list, so that
 * is a compile-time refusal. Null for every other shape (nothing lowered). */
export function lowerEmitApplyCall(L: Lowerer, call: ts.CallExpression, loc: SrcLoc): IrExpr | null {
  const apply = call.expression;
  if (!ts.isPropertyAccessExpression(apply) || apply.questionDotToken !== undefined || apply.name.text !== "apply") return null;
  const emitAcc = apply.expression;
  if (!ts.isPropertyAccessExpression(emitAcc) || emitAcc.questionDotToken !== undefined || emitAcc.name.text !== "emit") return null;
  if (call.arguments.length !== 2) return null;
  const thisNode = call.arguments[0]!;
  const argsNode = call.arguments[1]!;
  // Only plain references: the receiver is lowered once here, and an identifier
  // or `this` read has no effect of its own, so a shape declined below is safe.
  const pureRef = (n: ts.Expression): boolean => ts.isIdentifier(n) || n.kind === ts.SyntaxKind.ThisKeyword;
  if (!pureRef(emitAcc.expression) || !pureRef(thisNode) || ts.isSpreadElement(argsNode)) return null;
  if (emitAcc.expression.getText() !== thisNode.getText()) return null;
  const recv = L.lowerExpr(emitAcc.expression);
  if (recv.type.kind !== "object") return null;
  const info = L.classes.get(recv.type.className);
  if (!info || !emitterRooted(L, info) || L.findMethodOn(info, "emit") !== null) return null;
  // No TYPED listener can be reached by this emit: a typed listener on the
  // receiver's root keys, the untyped bucket, or the program-wide 'error' key
  // (emit-only signatures do not count; a dyn listener takes the list).
  const rootKey = emitterRootKey(info);
  for (const [key, sig] of emitterEvents(L)) {
    // The meta events (newListener, removeListener) and 'error' are program-wide: an emit of them reaches every listener of that name.
    const reachable = key === "error" || META_EVENTS.has(key) || key.startsWith(`${rootKey}\u0000`) || key.startsWith("*\u0000");
    // A typed listener whose function type has a dyn box IS reachable: the registration carries the box
    // (scr_emitter_on_boxed) and the runtime calls it through the box's checked thunk, converting each
    // dynamic argument into the declared parameter. Only a type with no box is out of reach.
    if (reachable && sig.typedUnboxableAt !== null) {
      L.noLowering(
        `'emit' applied to a dynamic argument list on '${evDisplayName(key)}', which reaches a typed listener registered at ${sig.typedUnboxableAt}`,
        call,
        "Node spreads the list into each listener call, and a listener whose function type has no dynamic box (a parameter that cannot cross into a dynamic value) cannot take a dynamic list at run time. Leave the listener's parameters unannotated so it is checked-dynamic, or emit with literal arguments",
      );
    }
  }
  const arr = L.lowerExpr(argsNode);
  const getRecord = (id: string) => L.shapes.get(id);
  const getUnion = (id: string) => L.unions.get(id);
  if (arr.type.kind !== "dyn" && !canConvertToDyn(arr.type, getRecord, getUnion)) {
    L.noLowering(
      `'emit.apply' with an argument list of type '${L.fmt(arr.type)}'`,
      call,
      "the argument list must box into a dynamic value",
    );
  }
  const dynArr: IrExpr = arr.type.kind === "dyn" ? arr : { kind: "dynFrom", value: arr, type: DYN, loc };
  return { kind: "libCall", fn: "emitter.emitDyn", args: [recv, dynArr], type: BOOL, loc };
}

export function lowerUnnamedEmitterCall(L: Lowerer, call: ts.CallExpression,
  member: string, recv: IrExpr, nameIr: IrExpr, loc: SrcLoc): IrExpr {
  if (member === "listenerCount") {
    if (call.arguments.length !== 1) {
      L.noLowering(`listenerCount with ${call.arguments.length} arguments on a dynamic receiver`, call);
    }
    return { kind: "libCall", fn: "emitter.count", args: [recv, nameIr], type: F64, loc };
  }
  const registering = REGISTER_MEMBERS.has(member);
  if (call.arguments.length < 2) {
    L.noLowering(`${member} with ${call.arguments.length} arguments`, call, "the supported form is (eventName, listener)");
  }
  const cbNode = call.arguments[1]!;
  const getRecord = (id: string) => L.shapes.get(id);
  const getUnion = (id: string) => L.unions.get(id);
  let cb = L.lowerExpr(cbNode);
  if (cb.type.kind === "union") cb = L.maybeNarrow(cb, cbNode);
  let cbDyn: IrExpr;
  if (cb.type.kind === "dyn") {
    cbDyn = cb;
  } else {
    if (cb.type.kind !== "func" || !canBoxFuncIntoDyn(cb.type, getRecord, getUnion)) {
      L.noLowering(
        `'${member}' with a listener of this signature on a dynamic receiver`,
        cbNode,
        "a listener registered under a computed event name must box across the dynamic boundary",
      );
    }
    cbDyn = { kind: "dynFrom", value: cb, type: DYN, loc };
  }
  const once = member === "once" || member === "prependOnceListener";
  const prepend = member === "prependListener" || member === "prependOnceListener";
  return dynListenerRegistration(L, [], recv, nameIr, cbDyn, registering, once, prepend, false, loc);
}

/** A listener argument: lowered, checked void-returning, and its
 * parameters checked as a typeEquals PREFIX of the event tuple. */
function lowerListenerArg(
  L: Lowerer,
  member: string,
  name: string,
  node: ts.Expression,
  tuple: IrType[],
): IrExpr {
  // Unannotated non-empty parameter lists have no static types (checker
  // `any`; dyn in JS sources) — say so before the blanket type fence speaks.
  if ((ts.isArrowFunction(node) || ts.isFunctionExpression(node)) && node.parameters.length > 0) {
    for (const p of node.parameters) {
      if (p.type === undefined && ts.isIdentifier(p.name)) {
        const mapped = (() => {
          try {
            return L.mapTypeOf(L.typeOf(p.name));
          } catch {
            return null;
          }
        })();
        if (mapped === null || mapped.kind === "dyn" || mapped.kind === "jsval") {
          L.noLowering(
            `'${member}' listeners with unannotated parameters`,
            p,
            "EventEmitter's declared listener type is (...args: any[]) — annotate each parameter with the emitted argument's type",
          );
        }
      }
    }
  }
  const cb = L.lowerExpr(node);
  // A bare name lowered checked-dynamic: the caller takes the dyn listener path.
  if (cb.type.kind === "dyn" && ts.isIdentifier(node)) return cb;
  if (cb.type.kind !== "func") {
    L.noLowering(`'${member}' with a non-function listener`, node);
  }
  const cbT = cb.type as IrType & { kind: "func" };
  // Node ignores listener return values, so value-returning listeners
  // (expression-body arrows, mustCall wrappers) register fine — the
  // emitted invoke adapter calls through the listener's true signature
  // and discards (releasing refcounted results). An async listener's
  // promise is abandoned unobserved (SEMANTICS.md).
  if (META_EVENTS.has(name) && cbT.params.length > 1) {
    L.noLowering(
      `'${name}' listeners taking the listener-function argument`,
      node,
      "meta-event listeners take at most the event name (the listener argument has no unified static type)",
    );
  }
  if (cbT.params.length > tuple.length) {
    L.noLowering(
      `a '${name}' listener declaring ${cbT.params.length} parameters where the event's tuple has ${tuple.length}`,
      node,
      "listeners may declare a prefix of the event's emitted arguments",
    );
  }
  for (let i = 0; i < cbT.params.length; i++) {
    if (!typeEquals(cbT.params[i]!, tuple[i]!)) {
      L.noLowering(
        `a '${name}' listener whose parameter ${i} is '${L.fmt(cbT.params[i]!)}' where the event's tuple has '${L.fmt(tuple[i]!)}'`,
        node,
        "every emit site and listener of one event name must agree on one argument tuple",
      );
    }
  }
  return cb;
}

/** A registration, removal, list or count whose event name is a string known only at run time. It is the same call on the
 * receiver as an untyped value, which the runtime answers by name (the `%eeReg` row holds every event the program names,
 * each with its own tuple), so typed listeners and emits keep their static lowering. Null for a literal name (and for a
 * loop over literal names), which lowers as before. */
function lowerRunTimeNamedCall(L: Lowerer, call: ts.CallExpression, access: ts.PropertyAccessExpression, member: string,
  lowerReceiver: () => IrExpr): IrExpr | null {
  const chains = REGISTRATIONS.has(member) || member === "off" || member === "removeListener";
  const arity = chains ? 2 : member === "listeners" || member === "rawListeners" || member === "listenerCount" ? 1 : 0;
  const args = call.arguments;
  if (arity === 0 || args.length !== arity || args.some((a) => ts.isSpreadElement(a))) return null;
  const nameType = L.typeOf(args[0]!);
  if (nameType.isStringLiteralType() || (chains && loopLiteralNamesOf(L, args[0]!) !== null)) return null;
  const mapped = L.mapTypeOf(nameType)?.kind;
  if (mapped !== undefined && mapped !== null && mapped !== "string" && mapped !== "dyn") return null; // a symbol name keeps its refusal
  // The list stays untyped, where each entry keeps its identity; a typed array would hold fresh wrappers, so only the
  // loop that reads it in place is lowered.
  if ((member === "listeners" || member === "rawListeners") && !(ts.isForOfStatement(call.parent) && call.parent.expression === call)) return null;
  const loc = locOf(call);
  const receiver = lowerReceiver();
  const recvT = receiver.type;
  if (!canConvertToDyn(recvT, (id) => L.shapes.get(id), (id) => L.unions.get(id))) return null;
  const invoke = (recv: IrExpr, values: IrExpr[]): IrExpr => ({
    kind: "dynInvoke",
    recv: { kind: "dynFrom", value: recv, type: DYN, loc },
    method: member,
    calleeName: v8CallSite(access),
    args: values,
    type: DYN,
    loc,
  });
  const values = args.map((a) => L.lowerExprExpecting(a, DYN));
  if (member === "listenerCount") return { kind: "dynCheck", value: invoke(receiver, values), type: F64, loc };
  if (!chains) return invoke(receiver, values);
  // The chaining forms answer the receiver, kept in its static type. A registration also binds the listener's `this`,
  // as the call-site arm does: the listener value says nothing here about whether its body reads it.
  const binds = REGISTRATIONS.has(member);
  const key = `emitter.byName:${member}:${typeKey(recvT)}`;
  let helper = L.arrHofHelpers.get(key);
  if (!helper) {
    helper = `%emitter.byName.${L.arrHofHelpers.size}`;
    L.arrHofHelpers.set(key, helper);
    const params = [
      { localId: "r.0", name: "r", type: recvT },
      { localId: "n.0", name: "n", type: DYN },
      { localId: "f.0", name: "f", type: DYN },
    ];
    const ref = (localId: string, type: IrType): IrExpr => ({ kind: "varRef", localId, type, loc });
    L.liftedFns.push({
      name: helper,
      params,
      returnType: recvT,
      locals: params.map((p) => ({ id: p.localId, name: p.name, type: p.type, mutable: false })),
      body: [
        ...(binds
          ? [{ kind: "exprStmt" as const, expr: { kind: "libCall" as const, fn: "emitter.bindNextThis" as const, args: [{ kind: "dynFrom" as const, value: ref("r.0", recvT), type: DYN, loc }], type: VOID, loc }, loc }]
          : []),
        { kind: "exprStmt", expr: invoke(ref("r.0", recvT), [ref("n.0", DYN), ref("f.0", DYN)]), loc },
        { kind: "return", value: ref("r.0", recvT), loc },
      ],
      loc,
    });
  }
  return { kind: "call", callee: helper, args: [receiver, ...values], type: recvT, loc };
}

/** `recv.<member>(...)` over an emitter-rooted receiver — the whole
 * EventEmitter method surface. Returns null only for members this spoke
 * does not own (the caller falls through to its own fences).
 *
 * `superRecv` is the `super.<member>(...)` spelling (lowerSuperMethodCall
 * routes here): the receiver is the current method's `this`, and emit
 * NEVER dispatches through an override at-or-below the lexical class —
 * JS's static super dispatch (the nearest override STRICTLY ABOVE the
 * lexical class still answers, exactly like a prototype-chain walk). */
const REGISTRATIONS = new Set(["on", "once", "addListener", "prependListener", "prependOnceListener"]);
/** Stream methods a program passes as listeners (`s.once("finish", s.destroy)`): each runs on `this`. */
const METHOD_LISTENERS = new Set(["destroy", "end", "resume", "pause", "cork", "uncork", "read", "write"]);

/** True when the listener argument is a non-arrow function of a JavaScript source (or one declaring `this:`) whose own
 * body reads `this`: Node calls it with the emitter as `this`. */
function listenerReadsThis(L: Lowerer, arg: ts.Expression): boolean {
  let fn: ts.Node = arg;
  if (ts.isPropertyAccessExpression(arg) && METHOD_LISTENERS.has(arg.name.text) && isJsSourceFile(arg.getSourceFile())) return true;
  if (ts.isIdentifier(arg)) {
    const sym = L.resolveValueSymbol(arg) ?? L.checker.getSymbolAtLocation(arg);
    const decl = sym ? L.checker.valueDeclarationOf(sym) : undefined;
    if (decl === undefined) return false;
    const d = decl as ts.Declaration;
    fn = ts.isVariableDeclaration(d) && d.initializer !== undefined ? d.initializer : d;
  }
  if (!ts.isFunctionExpression(fn) && !ts.isFunctionDeclaration(fn)) return false;
  const first = fn.parameters[0];
  const declared = first !== undefined && ts.isIdentifier(first.name) && first.name.text === "this";
  if (fn.body === undefined || (!declared && !isJsSourceFile(fn.getSourceFile()))) return false;
  const stack: ts.Node[] = [fn.body];
  while (stack.length > 0) {
    const n = stack.pop()!;
    if (n.kind === ts.SyntaxKind.ThisKeyword) return true;
    if (ts.isFunctionExpression(n) || ts.isFunctionDeclaration(n) || ts.isClassDeclaration(n) || ts.isClassExpression(n) || ts.isMethodDeclaration(n)) continue;
    ts.forEachChild(n, (c) => {
      stack.push(c);
    });
  }
  return false;
}

const MIXIN_THIS = new WeakMap<Lowerer, boolean>();

/** True when some class mixes the emitter in AND some registration's listener reads `this`: such a program stores on each
 * mixed-in instance's hidden emitter the instance it belongs to (emitter.setOwner), so that listener gets the instance
 * as in Node. Every other program emits nothing for it. */
export function mixinListenersReadThis(L: Lowerer): boolean {
  let found = MIXIN_THIS.get(L);
  if (found !== undefined) return found;
  found = false;
  if ([...L.classes.values()].some((c) => c.emitterMixin === true)) {
    for (const sf of L.program.getSourceFiles()) {
      if (sf.isDeclarationFile) continue;
      ts.walkPreorder(sf, (n) => {
        if (!ts.isCallExpression(n) || !ts.isPropertyAccessExpression(n.expression) || !REGISTRATIONS.has(n.expression.name.text)) return undefined;
        const listener = n.arguments[1];
        if (listener === undefined || !listenerReadsThis(L, listener)) return undefined;
        found = true;
        return "stop";
      });
      if (found) break;
    }
  }
  MIXIN_THIS.set(L, found);
  return found;
}

export function lowerEmitterMethodCall(L: Lowerer, call: ts.CallExpression,
  access: ts.PropertyAccessExpression, info: ClassInfo,
  superRecv?: { thisRef: IrExpr; cls: ClassInfo },
  loweredRecv?: IrExpr,
  nameLit?: string): IrExpr | null {
  const result = lowerEmitterMethodCallBare(L, call, access, info, superRecv, loweredRecv, nameLit);
  const listener = call.arguments[1];
  if (result === null || (result.kind !== "libCall" && result.kind !== "call") || listener === undefined || !REGISTRATIONS.has(access.name.text) ||
      !listenerReadsThis(L, listener)) {
    return result;
  }
  // The receiver is evaluated once, into a hidden local, and names the emitter both for the binding and the registration.
  const recv = result.args[0];
  if (recv === undefined || recv.type.kind !== "object" || !L.dynConvertible(recv.type)) return result;
  const loc = locOf(call);
  const tmp = L.declareHiddenLocal("%thisEmitter", recv.type);
  const ref: IrExpr = { kind: "varRef", localId: tmp.id, type: recv.type, loc };
  const stmts: IrStmt[] = [
    { kind: "varDecl", localId: tmp.id, init: recv, loc },
    { kind: "exprStmt", expr: { kind: "libCall", fn: "emitter.bindNextThis", args: [{ kind: "dynFrom", value: ref, type: DYN, loc }], type: VOID, loc }, loc },
  ];
  return { kind: "seqExpr", stmts, result: { ...result, args: [ref, ...result.args.slice(1)] }, type: result.type, loc };
}

function lowerEmitterMethodCallBare(L: Lowerer, call: ts.CallExpression,
  access: ts.PropertyAccessExpression, info: ClassInfo,
  superRecv?: { thisRef: IrExpr; cls: ClassInfo },
  /** A receiver the caller already lowered to the emitter object (the
   * dyn-receiver narrowing in lower-calls): lowered once, never again. */
  loweredRecv?: IrExpr,
  /** The event name, when the caller has already picked a literal for a
   * non-literal argument (lowerDynEmitterReceiverCall's name switch). The
   * argument is then not re-read as a name. */
  nameLit?: string): IrExpr | null {
  const member = access.name.text;
  const loc = locOf(call);
  const args = call.arguments;
  const lowerReceiver = (): IrExpr => superRecv?.thisRef ?? loweredRecv ?? L.lowerExpr(access.expression);
  // The class VALUE, not an instance (`EventEmitter.setMaxListeners(n)` —
  // the receiver's checker type carries construct signatures; mapType
  // answers the instance object for every EventEmitter-symbol type, so the
  // instance dispatch conflated the two and handed the instance libCalls a
  // receiver that lowers to the class value, the setMax ICE). The statics
  // are a DIFFERENT surface: setMaxListeners(n) writes the process-wide
  // defaultMaxListeners (validated at runtime — Node's ERR_OUT_OF_RANGE);
  // everything else fences by its static name.
  if (superRecv === undefined && L.checker.getConstructSignatures(L.typeOf(access.expression)).length > 0) {
    if (member === "setMaxListeners" && args.length === 1) {
      if (L.mapTypeOf(L.typeOf(args[0]!))?.kind !== "f64") {
        // Node's runtime ladder over the dyn value ("setMaxListeners" is
        // the message's slot for the static form).
        const raw = L.lowerExpr(args[0]!);
        if (raw.type.kind === "dyn" || raw.kind === "unitLit" || L.dynConvertible(raw.type)) {
          const n: IrExpr = raw.type.kind === "dyn" ? raw : { kind: "dynFrom", value: raw, type: DYN, loc };
          return {
            kind: "libCall",
            fn: "emitter.setDefaultMaxChk",
            args: [n, { kind: "strLit", value: "setMaxListeners", type: STRING, loc }],
            type: VOID,
            loc,
          };
        }
      }
      const n = L.lowerExprExpecting(args[0]!, F64);
      if (n.type.kind !== "f64") {
        L.noLowering(
          `EventEmitter.setMaxListeners with a '${L.fmt(n.type)}' argument`,
          args[0]!,
          "the lowered form takes a number (Node throws ERR_INVALID_ARG_TYPE at runtime for other values)",
        );
      }
      return { kind: "libCall", fn: "emitter.setDefaultMax", args: [n], type: VOID, loc };
    }
    if (member === "setMaxListeners") {
      // The per-target form with a target that is provably NOT an
      // emitter/EventTarget (the invalid-input probes): Node validates n
      // first, then throws ERR_INVALID_ARG_TYPE on the target. Claimed
      // when n is a pure read (identifier/literal — nothing to evaluate)
      // and the target crosses into the checked-dynamic tree for the Received tail.
      if (args.length === 2 && !args.some(ts.isSpreadElement)) {
        const nT = L.mapTypeOf(L.typeOf(args[0]!));
        const tT = L.mapTypeOf(L.typeOf(args[1]!));
        const nPure = ts.isIdentifier(args[0]!) || ts.isLiteralExpression(args[0]!);
        const targetNotEmitter =
          tT !== null && tT.kind !== "dyn" && tT.kind !== "jsval" &&
          !(tT.kind === "object");
        if (nT?.kind === "f64" && nPure && targetNotEmitter) {
          const raw = L.lowerExpr(args[1]!);
          if (raw.type.kind === "dyn" || raw.kind === "unitLit" || L.dynConvertible(raw.type)) {
            const got: IrExpr = raw.type.kind === "dyn" ? raw : { kind: "dynFrom", value: raw, type: DYN, loc };
            return {
              kind: "libCall",
              fn: "error.argTypeThrow",
              args: [
                { kind: "strLit", value: "eventTargets", type: STRING, loc },
                { kind: "strLit", value: "an instance of EventEmitter or EventTarget", type: STRING, loc },
                got,
              ],
              type: VOID,
              loc,
            };
          }
        }
      }
      L.noLowering(
        `EventEmitter.setMaxListeners with ${args.length} arguments`,
        call,
        "the lowered static form is EventEmitter.setMaxListeners(n) — per-target application (…, ...eventTargets) has no lowering; call target.setMaxListeners(n) instead",
      );
    }
    L.noLowering(
      `the static EventEmitter.${member} form`,
      call,
      "instance emitters lower this member; the class-value statics have no lowering yet",
    );
  }
  const table = emitterEvents(L);

  const byName = superRecv === undefined && nameLit === undefined ? lowerRunTimeNamedCall(L, call, access, member, lowerReceiver) : null;
  if (byName !== null) return byName;

  if (REGISTER_MEMBERS.has(member) || member === "off" || member === "removeListener") {
    // Node's (type, listener) signature IGNORES extra arguments — admit
    // pure-read extras (literals/identifiers: nothing to evaluate) and
    // drop them; anything with effects keeps the fence.
    const extrasPure = args.slice(2).every((a) => ts.isIdentifier(a) || ts.isLiteralExpression(a));
    if (args.length < 2 || !extrasPure) {
      L.noLowering(`${member} with ${args.length} arguments`, call, "the supported form is (eventName, listener)");
    }
    // A loop-bound name (for (const e of [literals])): one static registration
    // per candidate name, selected by a string equality on the name. Exactly
    // one arm runs per call, and the last candidate needs no test because the
    // loop binding can only hold one of them.
    const loopNames = nameLit === undefined ? loopLiteralNamesOf(L, args[0]!) : null;
    if (loopNames !== null) {
      const arms: IrExpr[] = [];
      for (const n of loopNames) {
        const arm = lowerEmitterMethodCall(L, call, access, info, superRecv, loweredRecv, n);
        if (arm === null) return null;
        arms.push(arm);
      }
      const nameIR = L.lowerExpr(args[0]!);
      if (nameIR.type.kind !== "string") {
        L.noLowering(`${member} with a '${L.fmt(nameIR.type)}' event name`, args[0]!);
      }
      let acc: IrExpr = arms[arms.length - 1]!;
      for (let i = loopNames.length - 2; i >= 0; i--) {
        const cond: IrExpr = { kind: "strEq", negated: false, left: nameIR, right: strLit(loopNames[i]!, loc), type: BOOL, loc };
        acc = { kind: "ternary", cond, then: arms[i]!, else_: acc, type: arms[0]!.type, loc };
      }
      return acc;
    }
    const name = nameLit ?? eventNameOf(L, member, args[0]!);
    const key = evTableKey(info, name);
    const registering = REGISTER_MEMBERS.has(member);
    // The runtime fires the meta events INTERNALLY (scr_ee_emit_meta —
    // Node calls this.emit, which would dispatch through an emit
    // override): with an override anywhere the receiver's instances could
    // be, a registered meta listener is the one observer of that
    // divergence, so the registration is the honest fence site.
    if (registering && META_EVENTS.has(name)) {
      const ov = emitOverrideComparable(info);
      if (ov) {
        L.noLowering(
          `'${member}' of '${name}' while '${ov.def.jsName || ov.def.name}' overrides emit`,
          call,
          "the runtime fires meta events internally, which cannot route through an emit override",
        );
      }
    }
    const receiver = lowerReceiver();
    const once = member === "once" || member === "prependOnceListener";
    const prepend = member === "prependListener" || member === "prependOnceListener";
    // Stream 'data' rides its own two-slot payload ABI (bytes + string —
    // encoded streams deliver strings; scr_stream_emit_data): listeners
    // on readable-sided receivers register through DATA thunks that
    // unwrap the declared side (typed) or box by tag (dyn).
    const sides = streamSidesOf(L, info);
    // An 'error' listener on a stream (either side) with a TYPED Error
    // parameter (`(err: Error) => ...`): the runtime may hand it any value
    // (destroy(x) emits x unchanged, Node's behaviour). The parameter is
    // therefore lowered as checked-dynamic, the same path an unannotated
    // listener takes: its reads go through the dyn surface and the
    // Error-encoded wrapper unwraps at the boundary.
    const dynEvt: { tuple: IrType[]; streamData: boolean } | null =
      name === "error" && sides !== null
        ? { tuple: [{ kind: "object", className: "%Error" }], streamData: false }
        : name === "data" && (sides === "r" || sides === "rw") && dataListenerNeedsDyn(L, args[1]!)
          ? { tuple: [DYN], streamData: true }
          : null;
    if (dynEvt !== null) {
      const errTuple = dynEvt.tuple;
      const unparen = (e: ts.Expression): ts.Expression => {
        let x = e;
        while (ts.isParenthesizedExpression(x)) x = x.expression;
        return x;
      };
      // The listener expression: an inline function, or an identifier bound
      // to a const function expression (the initializer is the body).
      let listener: ts.Expression = unparen(args[1]!);
      if (ts.isIdentifier(listener)) {
        const sym = L.resolveValueSymbol(listener);
        const decls = sym ? L.checker.declarationsOf(sym) : [];
        const fd = decls.find((d) => ts.isFunctionDeclaration(d)) as ts.FunctionDeclaration | undefined;
        const vd = decls.find((d) => ts.isVariableDeclaration(d)) as ts.VariableDeclaration | undefined;
        const isConst = vd !== undefined && (vd.parent.flags & ts.NodeFlags.Const) !== 0;
        const init = vd?.initializer ? unparen(vd.initializer) : undefined;
        if (fd === undefined && isConst && init !== undefined && (ts.isArrowFunction(init) || ts.isFunctionExpression(init))) {
          listener = init;
        } else if (fd === undefined) {
          // Not a function declaration nor a const function expression: the
          // body (if any) is not resolvable here. A typed Error parameter on
          // such a listener would receive raw non-Error payloads, so refuse.
          const ft = L.mapTypeOf(L.typeOf(listener));
          if (ft?.kind === "func" && ft.params.length > 0 && ft.params[0]!.kind !== "dyn") {
            L.noLowering(
              `'${member}' of '${name}' with the listener '${listener.text}', whose body cannot be resolved at this site`,
              args[1]!,
              "the listener must be a function declaration or a const bound to a function expression (its dynamic instance needs the body)",
            );
          }
        }
      }
      if ((ts.isArrowFunction(listener) || ts.isFunctionExpression(listener)) && listener.parameters.length > 0) {
        const undo = L.dynParamsOf(listener, true);
        try {
          return lowerDynListenerCall(
            L, member, name, errTuple, receiver, listener, "func", registering, once, prepend, loc, dynEvt.streamData,
          );
        } finally {
          for (const u of undo) {
            L.chainNarrowedType.delete(u);
            if (ts.isParameter(u)) L.paramIrOverrides.delete(u);
          }
        }
      }
      // A NAMED listener with a typed first parameter: a SECOND instance of
      // the same body with that parameter typed dyn (monomorphisation). The
      // original instance stays for its other call sites.
      const declNode = ts.isIdentifier(listener) ? L.resolveValueSymbol(listener) : null;
      const decl = declNode ? L.checker.declarationsOf(declNode).find((d) => ts.isFunctionDeclaration(d)) as ts.FunctionDeclaration | undefined : undefined;
      if (decl !== undefined && decl.parent !== undefined && ts.isSourceFile(decl.parent)) {
        if (!decl.body) {
          L.noLowering(
            `'${member}' of '${name}' with a declaration-only listener '${decl.name?.text ?? "?"}'`,
            args[1]!,
            "the listener's body is not available, so its dynamic instance cannot be lowered — pass a function with a body",
          );
        }
        const clone = errDynCloneOf(L, decl, loc);
        if (clone !== null) {
          const cbDyn: IrExpr = {
            kind: "dynFrom",
            value: { kind: "closure", fnName: clone.fnName, captures: [], type: clone.type, loc },
            type: DYN,
            loc,
          };
          return dynListenerRegistration(L, errTuple, receiver, name, cbDyn, registering, once, prepend, dynEvt.streamData, loc);
        }
      }
    }
    if (name === "data" && (sides === "r" || sides === "rw")) {
      const dynFlavor = dynListenerFlavor(L, args[1]!);
      if (dynFlavor !== null) {
        return lowerDynListenerCall(
          L, member, name, [DYN], receiver, args[1]!, dynFlavor, registering, once, prepend, loc, true,
        );
      }
      const cb = L.lowerExpr(args[1]!);
      if (cb.type.kind !== "func") {
        L.noLowering(`'${member}' with a non-function listener`, args[1]!);
      }
      const cbT = cb.type as IrType & { kind: "func" };
      if (cbT.params.length > 1) {
        L.noLowering(
          `a 'data' listener declaring ${cbT.params.length} parameters where the event carries one chunk`,
          args[1]!,
        );
      }
      const p = cbT.params[0];
      if (p !== undefined && !(p.kind === "bytes" && p.elem === "u8") && p.kind !== "string") {
        L.noLowering(
          `a 'data' listener whose chunk parameter is '${L.fmt(p)}'`,
          args[1]!,
          "chunks are Buffers — or strings once setEncoding/the encoding option applies",
        );
      }
      if (!registering) {
        return {
          kind: "libCall",
          fn: "emitter.off",
          args: [receiver, strLit(name, loc), cb],
          type: receiver.type,
          loc,
        };
      }
      return {
        kind: "libCall",
        fn: "emitter.onData",
        args: [receiver, strLit(name, loc), cb, boolLit(once, loc), boolLit(prepend, loc)],
        type: receiver.type,
        loc,
      };
    }
    // Stream-rooted receivers consult the per-base FORCED tuples first
    // (runtime-emitted 'end'/'pipe'/... payloads); the dyn-listener check
    // below then sees the forced tuple exactly like a table one.
    const tuple = streamForcedTuple(L, info, name) ?? tupleOf(L, table, key, call);
    // In a program with a meta observer that reads more than the name, every
    // registration takes the dyn path: the runtime hands the observer each listener's
    // box as Node's second argument (programObservesMetaArgs).
    let dynFlavor = dynListenerFlavor(L, args[1]!);
    if (dynFlavor === null && registering && programObservesMetaArgs(L)) dynFlavor = "func";
    if (dynFlavor !== null) {
      return lowerDynListenerCall(
        L, member, name, tuple, receiver, args[1]!, dynFlavor, registering, once, prepend, loc, false,
      );
    }
    const cb = lowerListenerArg(L, member, name, args[1]!, tuple);
    // A bare name whose binding lowered checked-dynamic: a JS `var` function
    // read above its declaration (predeclareForwardVar widens the slot to dyn,
    // since the early read must hold `undefined`). The checker still types the
    // name as a function, so dynListenerFlavor could not see it; the dyn
    // listener path takes the box as the entry's identity, exactly as for any
    // other checked-dynamic listener value.
    if (cb.type.kind === "dyn") {
      return lowerDynListenerCall(
        L, member, name, tuple, receiver, args[1]!, "dyn", registering, once, prepend, loc, false,
      );
    }
    if (registering && cb.type.kind === "func" && cb.type.params.some((p) => p.kind !== "dyn") &&
        (ts.isArrowFunction(args[1]!) || ts.isFunctionExpression(args[1]!) || ts.isIdentifier(args[1]!))) {
      // A typed listener a dynamic emit may reach: the second lowering (emitter-twin.ts) hands it an erased
      // twin; the marker the reload left finds it.
      const k = twinMarkOf(args[1]!);
      const id = k === null ? null : twinIdentOf(args[1]!, k);
      L.twinSites.push(args[1]!);
      if (id !== null) {
        const tw = L.lowerExpr(id);
        if (tw.type.kind === "func") {
          L.twinApplied.push(args[1]!);
          return {
            kind: "libCall",
            fn: "emitter.onTwin",
            args: [receiver, strLit(name, loc), cb, boolLit(once, loc), boolLit(prepend, loc), tw],
            type: receiver.type,
            loc,
          };
        }
      }
      L.twinCandidates.push(args[1]!);
    }
    return {
      kind: "libCall",
      fn: registering ? "emitter.on" : "emitter.off",
      args: registering
        ? [receiver, strLit(name, loc), cb, boolLit(once, loc), boolLit(prepend, loc)]
        : [receiver, strLit(name, loc), cb],
      type: receiver.type,
      loc,
    };
  }

  if (member === "emit") {
    if (args.length === 0) {
      L.noLowering("emit without an event name", call);
    }
    const emitAs = (name: string): IrExpr => {
      const key = evTableKey(info, name);
    const receiver = lowerReceiver();
    if (name === "error") {
      // The special event: exactly one %Error-rooted payload; no listener
      // means the runtime THROWS it (emitter.emitError, may-throw).
      if (args.length !== 2) {
        L.noLowering(
          `emit('error') with ${args.length - 1} payload arguments`,
          call,
          "the supported form is emit('error', err) with an Error-hierarchy payload (non-Error payloads would need Node's ERR_UNHANDLED_ERROR wrapping — no lowering yet)",
        );
      }
      let err = L.lowerExpr(args[1]!);
      // An `unknown`/`any` payload (a callback's `err`): the checked exit
      // into the Error hierarchy, the same validated narrowing `err as
      // Error` takes -- the listener slot is typed %Error.
      if (err.type.kind === "dyn") {
        err = L.coerceInto(args[1]!, err, { kind: "object", className: "%Error" });
      }
      const rootsAtError = (t: IrType): boolean => {
        if (t.kind !== "object") return false;
        for (let c: ClassInfo | null = L.classes.get(t.className) ?? null; c; c = c.base) {
          if (c.def.name === "%Error") return true;
        }
        return false;
      };
      if (!rootsAtError(err.type)) {
        L.noLowering(
          `emit('error') with a '${L.fmt(err.type)}' payload`,
          args[1]!,
          "the supported payload is an Error-hierarchy instance",
        );
      }
      return emitDispatchExpr(
        L, info, name, [{ kind: "object", className: "%Error" }],
        receiver, [L.upcastTo(err, "%Error")], superRecv?.cls, loc,
      );
    }
    // Stream 'data' rides the two-slot payload ABI: a user emit fills
    // the chunk's slot (bytes or string), NULLs the other.
    const emitSides = streamSidesOf(L, info);
    if (name === "data" && (emitSides === "r" || emitSides === "rw")) {
      if (args.length !== 2) {
        L.noLowering(`emit('data') with ${args.length - 1} payload arguments`, call, "the event carries one chunk (a Buffer or string)");
      }
      const chunk = L.lowerExpr(args[1]!);
      if (!(chunk.type.kind === "bytes" && chunk.type.elem === "u8") && chunk.type.kind !== "string") {
        L.noLowering(`emit('data') with a '${L.fmt(chunk.type)}' chunk`, args[1]!, "chunks are Buffers or strings");
      }
      return {
        kind: "libCall",
        fn: "emitter.emitData",
        args: [receiver, strLit(name, loc), chunk],
        type: BOOL,
        loc,
      };
    }
    const tuple = streamForcedTuple(L, info, name) ?? tupleOf(L, table, key, call);
    const sig = sigAt(table, key);
    const padFromDyn = args.length - 1 < tuple.length && sig !== undefined && (sig.dynListener || !sig.listened) &&
      tuple.slice(args.length - 1).every((t) => t.kind === "dyn");
    if (args.length - 1 !== tuple.length && !padFromDyn) {
      // An event nothing listens to: the call has no observable effect,
      // so the arity it disagrees on cannot matter.
      const noop = listenerlessEmitNoop(L, info, name, call, access, superRecv, loc);
      if (noop !== null) return noop;
      // EXTRA arguments past a tuple NO EMIT ever pinned. The tuple is then
      // the longest LISTENER's parameter list, and the rule this fence's own
      // hint recites — "listeners may declare a prefix" — says the trailing
      // positions are unobserved: the table's tuple is the maximum over every
      // registered listener, so nothing anywhere in the program declares a
      // parameter to receive them. Node passes them and the listeners ignore
      // them; the lowered dispatch drops them and the listeners see the same
      // thing.
      //
      // This is the SC2020 zapo dies on. `WaClient`'s constructor re-emits
      // `debug_transport_node_in` with one payload; a consumer who writes
      // `client.on('debug_transport_node_in', () => { n += 1 })` — a listener
      // that ignores the payload — pins the event's tuple to ZERO, and the
      // library's own constructor stopped compiling because of it.
      //
      // Held to arguments that are INERT (the same predicate the listenerless
      // no-op uses): dropping an expression is only sound when producing its
      // value is unobservable, and a dyn-flavored listener is excluded
      // outright — its adapter unboxes by position and would be handed
      // undefined where Node hands the payload.
      const droppable =
        sig !== undefined && !sig.fromEmit && !sig.dynListener &&
        args.length - 1 > tuple.length &&
        args.slice(1 + tuple.length).every((a) => inertEmitArg(L, a));
      if (droppable && process.env["SCRIPTC_EMIT_WHY"] !== undefined) {
        console.error(`[drop] ${loc.file}@${loc.start} '${name}': ${args.length - 1} args, tuple ${tuple.length}`);
      }
      if (!droppable) {
        L.noLowering(
          `emit('${name}') with ${args.length - 1} arguments where the event's tuple has ${tuple.length}`,
          call,
          "every emit site of one event name must supply the same argument tuple (listeners may declare a prefix)",
        );
      }
    }
    // Tell each object-literal payload what its event's tuple says it is. The
    // typed-events overload pair makes tsc contextually type these arguments
    // `unknown` (the forwarding `(event: string, ...args: unknown[])` arm
    // wins overload resolution), so a literal assembled out of an UNTYPED
    // emitter's callback parameters has no mappable type from EITHER
    // direction and the literal lowering refuses it — while the emitter
    // itself has known the answer since the table was built. Recording the
    // position is all that is needed; lowerObjectLiteral consults it one step
    // before its type fence, so nothing that lowers today changes.
    for (let i = 1; i < args.length && i - 1 < tuple.length; i++) {
      let a: ts.Expression = args[i]!;
      while (ts.isParenthesizedExpression(a)) a = a.expression;
      const want = tuple[i - 1];
      if (want !== undefined && want.kind === "record" && ts.isObjectLiteralExpression(a)) {
        L.emitPayloadShapes.set(a, want);
      }
    }
    if (process.env["SCRIPTC_EMIT_WHY"] !== undefined) {
      const parts = args.slice(1).map((a, i) => {
        let ck = "?";
        let mp = "?";
        let lw = "?";
        try { ck = L.checker.typeToString(L.typeOf(a)); } catch { ck = "<throws>"; }
        try { const m = L.mapTypeOf(L.typeOf(a)); mp = m === null ? "null" : L.fmt(m); } catch { mp = "<throws>"; }
        try { lw = L.fmt(L.lowerExpr(a).type); } catch (e) { lw = `<fences: ${String((e as { diag?: { message?: string } }).diag?.message ?? (e as Error).message ?? e).slice(0, 160)}>`; }
        let cx = "?";
        try { const c = L.checker.getContextualType(a); cx = c === undefined ? "none" : L.checker.typeToString(c); } catch { cx = "<throws>"; }
        return `arg${i}: checker='${ck}' ctx='${cx}' mapped='${mp}' lowered='${lw}' want='${tuple[i] ? L.fmt(tuple[i]!) : "<none>"}'`;
      });
      console.error(`[emit] ${loc.file}@${loc.start} '${name}' tuple=${tuple.length}[${tuple.map((t) => L.fmt(t)).join(", ")}] ${parts.join(" | ")}`);
    }
    const payload = args.slice(1, 1 + tuple.length).map((a, i) => {
      // A DYN tuple position with an OBJECT LITERAL payload takes the dyn
      // literal builder directly. The position is dyn because nothing in
      // the program typed the event (the mergeEmit fallback above), and the
      // literal's own checker type is the reason: `{ node, frame }` out of
      // an untyped emitter's callback is `{ node: any; frame: any }`, which
      // has a DYNAMIC representation and no static one. Reading each field
      // as a dyn is exactly what the members already are, so the object the
      // listener receives carries the same values Node's does. This is the
      // rule the dyn-argument path in lower-containers already applies at
      // its own boundary; without it the payload met the record fence one
      // step later and the site kept a refusal, just under a different code.
      let v: ts.Expression = a;
      while (ts.isParenthesizedExpression(v)) v = v.expression;
      if (tuple[i]?.kind === "dyn" && ts.isObjectLiteralExpression(v)) {
        return lowerDynObjectLiteral(L, v);
      }
      return L.lowerExprExpecting(a, tuple[i]);
    });
    // The trailing positions this site does not supply read undefined.
    while (payload.length < tuple.length) payload.push(dynUndefinedExpr(loc));
    return emitDispatchExpr(L, info, name, tuple, receiver, payload, superRecv?.cls, loc,
      unheardEmitIsSkippable(L, name, access.expression, args));
    };
    const computed = nameLit !== undefined ? null : computedEmitNames(L, info, access, args);
    if (computed === null) return emitAs(nameLit ?? eventNameOf(L, member, args[0]!));
    return computedEmitDispatch(L, call, access, args, info, computed, emitAs, loc);
  }

  // The pure-introspection members take ANY string-typed name — no tuple
  // is involved, so the literal rule has nothing to protect (a meta
  // listener naturally passes its name parameter along).
  if (member === "removeAllListeners") {
    if (args.length > 1) {
      L.noLowering(`removeAllListeners with ${args.length} arguments`, call);
    }
    const all = args.length === 0;
    const receiver = lowerReceiver();
    const name = all ? strLit("", loc) : L.lowerExprExpecting(args[0]!, STRING);
    if (name.type.kind !== "string") {
      L.noLowering(`removeAllListeners with a '${L.fmt(name.type)}' event name`, args[0] ?? call);
    }
    return {
      kind: "libCall",
      fn: "emitter.removeAll",
      args: [receiver, name, boolLit(all, loc)],
      type: receiver.type,
      loc,
    };
  }

  if (member === "listenerCount") {
    if (args.length !== 1 && args.length !== 2) {
      L.noLowering(`listenerCount with ${args.length} arguments`, call);
    }
    const receiver = lowerReceiver();
    const name = nameLit !== undefined ? strLit(nameLit, loc) : L.lowerExprExpecting(args[0]!, STRING);
    if (name.type.kind !== "string") {
      L.noLowering(`listenerCount with a '${L.fmt(name.type)}' event name`, args[0]!);
    }
    if (args.length === 2) {
      // The fn filter matches by identity — the listener's own type is
      // its word; no tuple check is needed to count.
      const cb = L.lowerExpr(args[1]!);
      if (cb.type.kind !== "func") {
        L.noLowering(`listenerCount with a non-function filter`, args[1]!);
      }
      return { kind: "libCall", fn: "emitter.countFn", args: [receiver, name, cb], type: F64, loc };
    }
    return { kind: "libCall", fn: "emitter.count", args: [receiver, name], type: F64, loc };
  }

  if (member === "listeners" || member === "rawListeners") {
    // A fresh +1 closure array of the event's listeners in list order,
    // element-typed by the event's unified tuple: every registered
    // listener declared a typeEquals PREFIX of it, and calling one through
    // the full-tuple signature delivers exactly what emit would (extra
    // trailing arguments are ignored — JS's semantics, and the C calling
    // convention's). The event NAME must be a compile-time literal — the
    // element type depends on it. Both members answer the ORIGINALS: the
    // once wrapper is runtime-internal, so rawListeners' wrapper identity
    // is a documented divergence (SEMANTICS.md).
    if (args.length !== 1) {
      L.noLowering(`${member} with ${args.length} arguments`, call, "the supported form is (eventName)");
    }
    const name = eventNameOf(L, member, args[0]!);
    const key = evTableKey(info, name);
    const sig = sigAt(table, key);
    if (sig?.dynListener) {
      // A dyn-adapted registration means the runtime bucket can hold
      // originals of MIXED signatures — no one honest element type.
      L.noLowering(
        `${member} of the event '${name}'`,
        call,
        "a listener of this event is checked-dynamic (unannotated parameters), so the listener array has no one static element type — listenerCount(name) counts",
      );
    }
    const tuple = tupleOf(L, table, key, call);
    const receiver = lowerReceiver();
    return {
      kind: "libCall",
      fn: "emitter.listeners",
      args: [receiver, strLit(name, loc)],
      type: arrayOf({ kind: "func", params: tuple, ret: { kind: "void" } }),
      loc,
    };
  }

  if (member === "eventNames") {
    if (args.length !== 0) L.noLowering(`eventNames with ${args.length} arguments`, call);
    const receiver = lowerReceiver();
    return { kind: "libCall", fn: "emitter.names", args: [receiver], type: arrayOf(STRING), loc };
  }

  if (member === "setMaxListeners") {
    if (args.length !== 1) L.noLowering(`setMaxListeners with ${args.length} arguments`, call);
    const receiver = lowerReceiver();
    if (L.mapTypeOf(L.typeOf(args[0]!))?.kind !== "f64") {
      // The invalid-input probes (string n, dyn helpers): Node's ladder
      // runs at runtime — ERR_INVALID_ARG_TYPE for non-numbers,
      // ERR_OUT_OF_RANGE below zero, and a well-typed dyn still applies.
      const raw = L.lowerExpr(args[0]!);
      if (raw.type.kind === "dyn" || raw.kind === "unitLit" || L.dynConvertible(raw.type)) {
        const n: IrExpr = raw.type.kind === "dyn" ? raw : { kind: "dynFrom", value: raw, type: DYN, loc };
        return { kind: "libCall", fn: "emitter.setMaxChk", args: [receiver, n], type: receiver.type, loc };
      }
    }
    const n = L.lowerExprExpecting(args[0]!, F64);
    return { kind: "libCall", fn: "emitter.setMax", args: [receiver, n], type: receiver.type, loc };
  }

  if (member === "getMaxListeners") {
    if (args.length !== 0) L.noLowering(`getMaxListeners with ${args.length} arguments`, call);
    const receiver = lowerReceiver();
    return { kind: "libCall", fn: "emitter.getMax", args: [receiver], type: F64, loc };
  }

  return null;
}

/* ── emit overrides (`class Logged extends EventEmitter { emit(...) }`) ──
 * The one EventEmitter member a subclass may re-declare, in the FORWARDING
 * SHAPE: `emit(event: string, ...args: unknown[]): boolean` whose rest
 * parameter appears only as `super.emit(event, ...args)` in the method's
 * own body (`event` reads freely; writes to it would un-pin the forward's
 * name). The static story is per-event monomorphization, riding the same
 * program-global tuple table as every emit site: each event name that can
 * dispatch through the override gets one specialization method `emit:<e>`
 * — a REAL hierarchy method (vtable participation, override-exact ABI
 * `(this, ...tuple) => bool`), whose body is the user body with `event`
 * bound to the name and the super-forward lowered to the runtime emit (or
 * to the nearest override ancestor's specialization — JS's super chain).
 * Dispatch at emit sites is then the ordinary whole-program rule: a
 * receiver at-or-below an override class calls the specialization directly
 * (virtually when a deeper override exists); a receiver ABOVE every
 * override (a plain EventEmitter binding) routes through an interned
 * helper that tests the dynamic class per topmost override subtree
 * (preorder-interval instanceOf) and falls through to the runtime emit.
 * What stays out: the runtime's INTERNAL meta-event emission cannot route
 * through an override, so registering 'newListener'/'removeListener'
 * listeners fences while a comparable override exists (the registration
 * is the one observer); every other member keeps the override fence. */

export interface EmitOverrideRec {
  decl: ts.MethodDeclaration;
  eventSym: ts.Symbol;
  restSym: ts.Symbol;
}

/** The lowering context of one specialization body (lowerEmitOverrideSpec
 * sets it; lowerSuperMethodCall's forward interception reads it). */
export interface EmitSpecCtx {
  info: ClassInfo;
  event: string;
  tuple: IrType[];
  eventSym: ts.Symbol;
  restSym: ts.Symbol;
  tupleParams: IrLocal[];
}

/** One queued specialization: `%<class>.emit:<event>`, lowered in the
 * drive loop's fixpoint (its body can queue further specializations —
 * the super-forward chain — and generic instances). */
export interface EmitSpecRequest {
  info: ClassInfo;
  event: string;
  tuple: IrType[];
  /** Per-class body ordinal: bodies past the first suppress coverage
   * stats (one source method, many monomorphized copies). */
  ordinal: number;
}

/** Why a subclass `emit` declaration is NOT the forwarding shape, or null
 * when it conforms. Checked at class collection; the recorded override
 * then lowers per event with no further shape questions. */
export function emitOverrideShapeReason(L: Lowerer, member: ts.MethodDeclaration): string | null {
  if (!member.body) return "the declaration has no body";
  if (member.asteriskToken !== undefined) return "generator methods cannot answer emit's boolean";
  if ((member as { questionToken?: ts.Node }).questionToken !== undefined) return "optional method declarations have no lowering";
  if (member.typeParameters !== undefined) return "the compiled shape declares no type parameters";
  for (const m of member.modifiers ?? []) {
    if (m.kind === ts.SyntaxKind.AsyncKeyword) return "async methods answer a Promise, not emit's boolean";
    if (m.kind === ts.SyntaxKind.AbstractKeyword) return "abstract declarations have no body to lower";
    if (m.kind === ts.SyntaxKind.Decorator) return "decorated methods have no lowering";
  }
  if (member.parameters.length !== 2) return "it must declare exactly (event, ...args)";
  const p0 = member.parameters[0]!;
  const p1 = member.parameters[1]!;
  if (
    !ts.isIdentifier(p0.name) || p0.dotDotDotToken !== undefined ||
    p0.questionToken !== undefined || p0.initializer !== undefined ||
    (p0.modifiers?.length ?? 0) > 0
  ) {
    return "the event parameter must be a plain identifier";
  }
  if (
    !p1.dotDotDotToken || !ts.isIdentifier(p1.name) ||
    p1.initializer !== undefined || (p1.modifiers?.length ?? 0) > 0
  ) {
    return "the second parameter must be a plain rest parameter (...args)";
  }
  try {
    // TS: the event parameter must be annotated `string` (bivariance
    // admits it under the `string | symbol` base — symbols have no
    // lowering anyway). JS: unannotated is the only spelling (checker
    // `any`); the specialization binds it as the string it always is —
    // event names are compile-time literals program-wide.
    const p0T = L.mapTypeOf(L.typeOf(p0.name));
    const jsUnannotated =
      p0.type === undefined && isJsSourceFile(member.getSourceFile()) &&
      (p0T === null || p0T.kind === "dyn" || p0T.kind === "jsval");
    if (p0T?.kind !== "string" && !jsUnannotated) {
      return "the event parameter must be typed 'string' (symbol event names have no lowering)";
    }
    const sig = L.checker.getSignatureFromDeclaration(member);
    const ret = sig ? L.mapTypeOf(L.checker.getReturnTypeOfSignature(sig)) : null;
    if (ret?.kind !== "bool") {
      return "every code path must return a boolean (emit's contract)";
    }
  } catch {
    return "its signature does not resolve statically";
  }
  const eventSym = L.checker.getSymbolAtLocation(p0.name);
  const restSym = L.checker.getSymbolAtLocation(p1.name);
  if (!eventSym || !restSym) return "its parameters do not resolve statically";
  let reason: string | null = null;
  const visit = (n: ts.Node): void => {
    if (reason !== null) return;
    if (ts.isIdentifier(n)) {
      let s: ts.Symbol | undefined;
      try {
        s = L.checker.getSymbolAtLocation(n) ?? undefined;
      } catch {
        s = undefined;
      }
      if (s === restSym && !isEmitForwardSpread(L, member, n, eventSym)) {
        reason = "the rest parameter may only forward through super.emit(event, ...args) in the method's own body";
      } else if (s === eventSym && n !== p0.name && isWriteTarget(n)) {
        reason = "the event parameter cannot be reassigned (the forward's event name must stay pinned)";
      }
    }
    n.forEachChild(visit);
  };
  member.body.forEachChild(visit);
  return reason;
}

/** True when this rest-parameter reference is exactly the forward spread:
 * `super.emit(<event param>, ...<this identifier>)`, two arguments, sitting
 * in the override method's OWN body (a nested function could not reach the
 * specialization's tuple parameters). */
function isEmitForwardSpread(L: Lowerer, method: ts.MethodDeclaration, id: ts.Identifier, eventSym: ts.Symbol): boolean {
  const sp = id.parent;
  if (!ts.isSpreadElement(sp) || sp.expression !== id) return false;
  const call = sp.parent;
  if (!ts.isCallExpression(call) || call.arguments.length !== 2 || call.arguments[1] !== sp) return false;
  const callee = call.expression;
  if (
    !ts.isPropertyAccessExpression(callee) ||
    callee.expression.kind !== ts.SyntaxKind.SuperKeyword ||
    callee.name.text !== "emit"
  ) {
    return false;
  }
  const a0 = call.arguments[0]!;
  if (!ts.isIdentifier(a0)) return false;
  try {
    if (L.checker.getSymbolAtLocation(a0) !== eventSym) return false;
  } catch {
    return false;
  }
  for (let p: ts.Node | undefined = call.parent; p; p = p.parent) {
    if (p === method) return true;
    if (
      ts.isArrowFunction(p) || ts.isFunctionExpression(p) || ts.isFunctionDeclaration(p) ||
      ts.isMethodDeclaration(p) || ts.isConstructorDeclaration(p) ||
      ts.isGetAccessor(p) || ts.isSetAccessor(p) ||
      ts.isClassDeclaration(p) || ts.isClassExpression(p)
    ) {
      return false;
    }
  }
  return false;
}

/** True when the identifier sits in a WRITE position: assignment target
 * (destructuring patterns included — the climb crosses array/object
 * literal layers), ++/--, or a for-in/of initializer. */
function isWriteTarget(id: ts.Identifier): boolean {
  let n: ts.Node = id;
  for (;;) {
    const p: ts.Node = n.parent;
    if (ts.isBinaryExpression(p)) {
      const k = p.operatorToken.kind;
      return p.left === n && k >= ts.SyntaxKind.FirstAssignment && k <= ts.SyntaxKind.LastAssignment;
    }
    if (ts.isPostfixUnaryExpression(p) || ts.isPrefixUnaryExpression(p)) {
      return (
        (p.operator === ts.SyntaxKind.PlusPlusToken || p.operator === ts.SyntaxKind.MinusMinusToken) &&
        p.operand === n
      );
    }
    if (ts.isForOfStatement(p) || ts.isForInStatement(p)) return p.initializer === n;
    if (
      ts.isParenthesizedExpression(p) || ts.isArrayLiteralExpression(p) ||
      ts.isSpreadElement(p) || ts.isSpreadAssignment(p) ||
      ts.isShorthandPropertyAssignment(p) || ts.isObjectLiteralExpression(p) ||
      (ts.isPropertyAssignment(p) && p.initializer === n)
    ) {
      n = p;
      continue;
    }
    return false;
  }
}

/** The nearest class at-or-above `info` declaring an emit override. */
export function emitOverrideAtOrAbove(info: ClassInfo | null | undefined): ClassInfo | null {
  for (let c: ClassInfo | null = info ?? null; c; c = c.base) {
    if (c.emitOverride) return c;
  }
  return null;
}

/** Every STRICT descendant of `info` declaring an emit override. */
function collectEmitOverridesBelow(info: ClassInfo, out: ClassInfo[]): void {
  for (const s of info.subclasses) {
    if (s.emitOverride) out.push(s);
    collectEmitOverridesBelow(s, out);
  }
}

/** The topmost override classes strictly below `info` (deeper overrides
 * intercept these through the vtable — one interval test each covers a
 * whole override subtree). */
function topmostEmitOverridesBelow(info: ClassInfo): ClassInfo[] {
  const out: ClassInfo[] = [];
  const walk = (c: ClassInfo): void => {
    for (const s of c.subclasses) {
      if (s.emitOverride) out.push(s);
      else walk(s);
    }
  };
  walk(info);
  return out;
}

/** An emit-override class COMPARABLE to `info` (ancestor-or-self or
 * descendant — a dynamic instance under this static type could dispatch
 * through it), or null. The meta-registration fence's test. */
export function emitOverrideComparable(info: ClassInfo): ClassInfo | null {
  const above = emitOverrideAtOrAbove(info);
  if (above) return above;
  const below: ClassInfo[] = [];
  collectEmitOverridesBelow(info, below);
  return below[0] ?? null;
}

/** Interns the specialization `%<class>.emit:<event>`: registers the
 * method on the class (vtable participation — the ABI is `(this, ...tuple)
 * => bool` for every declarer of one event, override-exact by
 * construction) and queues the body for the drive loop's fixpoint. */
export function ensureEmitSpec(L: Lowerer, info: ClassInfo, event: string, tuple: IrType[]): void {
  const mName = `emit:${event}`;
  const key = `%${info.def.name}.${mName}`;
  if (L.emitSpecDone.has(key)) return;
  L.emitSpecDone.add(key);
  if (!info.methods.has(mName)) {
    info.methods.set(mName, { params: tuple.map((t) => ({ type: t, mode: "required" as const })), ret: BOOL });
    if (info.def.methods) info.def.methods.push(mName);
    else info.def.methods = [mName];
  }
  const ordinal = L.emitSpecQueue.filter((q) => q.info === info).length;
  L.emitSpecQueue.push({ info, event, tuple, ordinal });
}

/** One specialization body: the override method's statements lowered with
 * `event` bound to the name and hidden tuple parameters standing in for
 * the rest parameter (readable ONLY through the super-forward, which the
 * collection shape check guaranteed). */
export function lowerEmitOverrideSpec(L: Lowerer, req: EmitSpecRequest): IrFunction | null {
  const { info, event, tuple, ordinal } = req;
  const ov = info.emitOverride;
  if (!ov?.decl.body) return null;
  const className = info.def.name;
  const thisType: IrType = { kind: "object", className };
  const prevClass = L.currentClass;
  const prevSpec = L.emitSpecCtx;
  const prevSuppress = L.suppressStats;
  L.currentClass = info;
  L.suppressStats = prevSuppress || ordinal > 0;
  L.fnStack.push(newFnCtx(false, null, null, BOOL));
  try {
    const loc = locOf(ov.decl);
    const thisLocal = L.declareThis(thisType);
    const params: IrParam[] = [{ localId: thisLocal.id, name: "this", type: thisType }];
    const tupleParams: IrLocal[] = tuple.map((t, i) => {
      const p = L.declareHiddenLocal(`%ee${i}`, t);
      params.push({ localId: p.id, name: `%ee${i}`, type: t });
      return p;
    });
    const eventDecl = ov.decl.parameters[0]!;
    const eventLocal = L.declareLocal(
      eventDecl.name,
      ts.isIdentifier(eventDecl.name) ? eventDecl.name.text : "event",
      STRING,
      true,
    );
    const prologue: IrStmt[] = [
      { kind: "varDecl", localId: eventLocal.id, init: strLit(event, loc), loc },
    ];
    L.emitSpecCtx = { info, event, tuple, eventSym: ov.eventSym, restSym: ov.restSym, tupleParams };
    const body = [...prologue, ...L.lowerStmts(ov.decl.body.statements)];
    return {
      name: `%${className}.emit:${event}`,
      params,
      returnType: BOOL,
      locals: L.ctx.locals,
      body,
      loc,
    };
  } finally {
    L.emitSpecCtx = prevSpec;
    L.fnStack.pop();
    L.currentClass = prevClass;
    L.suppressStats = prevSuppress;
  }
}

/** The specialization body's `super.emit(event, ...args)` — matched
 * BEFORE the general super lowering (the event name is this
 * specialization's, not a source literal). The target is the nearest
 * override ancestor's specialization (JS's super chain) or the runtime
 * emit. Null when the call is not the forward (a literal-name super.emit
 * rides the general super-emitter route). */
export function emitSpecSuperForward(L: Lowerer, call: ts.CallExpression,
  access: ts.PropertyAccessExpression): IrExpr | null {
  const ctx = L.emitSpecCtx;
  if (!ctx || access.name.text !== "emit" || call.arguments.length !== 2) return null;
  const a0 = call.arguments[0]!;
  const a1 = call.arguments[1]!;
  if (!ts.isIdentifier(a0) || !ts.isSpreadElement(a1) || !ts.isIdentifier(a1.expression)) return null;
  if (L.checker.getSymbolAtLocation(a0) !== ctx.eventSym) return null;
  if (L.checker.getSymbolAtLocation(a1.expression) !== ctx.restSym) return null;
  const loc = locOf(call);
  const thisLocal = L.resolveThis();
  if (!thisLocal) return null;
  const thisRef: IrExpr = { kind: "varRef", localId: thisLocal.id, type: thisLocal.type, loc };
  const payload: IrExpr[] = ctx.tupleParams.map((p) => ({ kind: "varRef", localId: p.id, type: p.type, loc }));
  const anc = emitOverrideAtOrAbove(ctx.info.base);
  if (anc) {
    ensureEmitSpec(L, anc, ctx.event, ctx.tuple);
    const callee = `%${anc.def.name}.emit:${ctx.event}`;
    L.noteEdge(callee);
    return { kind: "call", callee, args: [L.upcastTo(thisRef, anc.def.name), ...payload], type: BOOL, loc };
  }
  if (ctx.event === "error") {
    return { kind: "libCall", fn: "emitter.emitError", args: [thisRef, strLit(ctx.event, loc), payload[0]!], type: BOOL, loc };
  }
  return { kind: "libCall", fn: "emitter.emit", args: [thisRef, strLit(ctx.event, loc), ...payload], type: BOOL, loc };
}

/** `super.<member>(...)` over an emitter-rooted base — the emitter spoke
 * with the current method's `this` as the receiver and STATIC dispatch
 * (an emit override at-or-below the lexical class never answers a super
 * call — JS's prototype-chain rule). */
export function lowerEmitterSuperCall(L: Lowerer, call: ts.CallExpression,
  access: ts.PropertyAccessExpression, cls: ClassInfo): IrExpr | null {
  const thisLocal = L.resolveThis();
  if (!thisLocal) return null;
  const loc = locOf(call);
  const thisRef: IrExpr = { kind: "varRef", localId: thisLocal.id, type: thisLocal.type, loc };
  return lowerEmitterMethodCall(L, call, access, cls, { thisRef, cls });
}

/** One emit site's dispatch: the plain runtime libCall when no override
 * is comparable to the receiver's static class; a direct or virtual
 * specialization call when an override sits at-or-above it; an interned
 * instanceOf-branch helper when overrides exist only strictly below
 * (evaluating receiver and payload exactly once as its arguments). */
/** A computed event name (the emit's first argument is not a string
 * literal) as the list of names it can take, or null when the argument is
 * a literal (eventNameOf owns that path). A union of string literals is
 * exactly its members. A plain `string` is every name a registration on
 * THIS receiver's root could carry: the registrations already in the
 * program (a receiver that is not emitter-rooted contributes to every
 * root), plus 'error', which throws when nothing listens. Any name outside
 * that set has no listener on this receiver, so the emit is Node's
 * `false` with no effect. An opaque registration (a name that is not a
 * literal) could name anything, so the set is not provable and the emit
 * fences. */
function computedEmitNames(L: Lowerer, info: ClassInfo, access: ts.PropertyAccessExpression, args: ts.NodeArray<ts.Expression>): string[] | null {
  void access;
  const nameArg = args[0]!;
  const t = L.typeOf(nameArg);
  if (t.isStringLiteralType()) return null;
  if (t.isUnionType() && ts.constituentTypes(t).every((c) => c.isStringLiteralType())) {
    return [...new Set(ts.constituentTypes(t).map((c) => (c as unknown as { value: string }).value))];
  }
  // A loop-bound name carries exactly its literal set: 'error' is a candidate
  // only when it is in that set (it is no candidate otherwise, so a multi-payload
  // emit of another name does not meet the 'error' arm's single-payload rule).
  const loopNames = loopLiteralNamesOf(L, nameArg);
  if (loopNames !== null) return loopNames;
  if ((t.flags & ts.TypeFlags.StringLike) === 0) return null;
  const regs = emitterRegistrations(L);
  if (regs.opaque) {
    L.noLowering(
      "emit with a computed event name",
      nameArg,
      `a registration whose event name is not a compile-time literal could name anything (${regs.opaqueAt ?? "unknown site"}), so the names this receiver can emit are not provable`,
    );
  }
  const root = emitterRootKey(info);
  if (root === "*") {
    L.noLowering("emit with a computed event name on a receiver that is not emitter-rooted", nameArg);
  }
  const names = new Set<string>(["error"]);
  for (const k of regs.keys) {
    if (k === "error" || META_EVENTS.has(k)) names.add(k);
    else if (k.startsWith(`${root}\u0000`) || k.startsWith("*\u0000")) names.add(evDisplayName(k));
  }
  return [...names];
}

/** True for an operand whose re-evaluation is unobservable: a name, `this`,
 * a literal, or a property read chain over one. The computed-name emit
 * lowers its receiver and payload once per candidate name. */
function pureEmitOperand(e: ts.Expression): boolean {
  let x: ts.Expression = e;
  while (ts.isParenthesizedExpression(x)) x = x.expression;
  if (ts.isIdentifier(x) || x.kind === ts.SyntaxKind.ThisKeyword || ts.isStringLiteralLike(x) ||
      ts.isNumericLiteral(x) || x.kind === ts.SyntaxKind.TrueKeyword || x.kind === ts.SyntaxKind.FalseKeyword ||
      x.kind === ts.SyntaxKind.NullKeyword) return true;
  if (ts.isPropertyAccessExpression(x)) return pureEmitOperand(x.expression);
  return false;
}

/** `emit(nameExpr, ...payload)` with a computed name: one emit per candidate
 * name, selected by a string equality on the name, falling through to
 * `false`. Each arm is the ordinary literal emit lowered under that name. */
function computedEmitDispatch(
  L: Lowerer, call: ts.CallExpression, access: ts.PropertyAccessExpression,
  args: ts.NodeArray<ts.Expression>, info: ClassInfo, names: string[],
  emitAs: (name: string) => IrExpr, loc: SrcLoc,
): IrExpr {
  void info;
  for (const a of [access.expression, ...args.slice(1)]) {
    if (!pureEmitOperand(a)) {
      L.noLowering(
        "emit with a computed event name and a non-trivial receiver or payload",
        a,
        "the emit lowers once per candidate event name, so its receiver and payload must be names or literals",
      );
    }
  }
  const nameIR = L.lowerExpr(args[0]!);
  if (nameIR.type.kind !== "string") {
    L.noLowering("emit with a computed event name of a non-string type", args[0]!);
  }
  let acc: IrExpr = boolLit(false, loc);
  for (let i = names.length - 1; i >= 0; i--) {
    const name = names[i]!;
    const arm = emitAs(name);
    if (arm.type.kind !== "bool") {
      L.noLowering("a computed-name emit arm that does not answer a boolean", call);
    }
    const cond: IrExpr = { kind: "strEq", negated: false, left: nameIR, right: strLit(name, loc), type: BOOL, loc };
    acc = { kind: "ternary", cond, then: arm, else_: acc, type: BOOL, loc };
  }
  return acc;
}

function emitDispatchExpr(
  L: Lowerer,
  info: ClassInfo,
  name: string,
  tuple: IrType[],
  receiver: IrExpr,
  payload: IrExpr[],
  superOf: ClassInfo | undefined,
  loc: SrcLoc,
  skippable = false,
): IrExpr {
  const method = `emit:${name}`;
  const runtime = (recv: IrExpr, args: IrExpr[]): IrExpr => {
    if (name === "error") {
      return { kind: "libCall", fn: "emitter.emitError", args: [recv, strLit(name, loc), args[0]!], type: BOOL, loc };
    }
    const emit: IrExpr = { kind: "libCall", fn: "emitter.emit", args: [recv, strLit(name, loc), ...args], type: BOOL, loc };
    if (!skippable) return emit;
    const count: IrExpr = { kind: "libCall", fn: "emitter.count", args: [recv, strLit(name, loc)], type: F64, loc };
    const zero: IrExpr = { kind: "numLit", value: 0, type: F64, loc };
    const heard: IrExpr = { kind: "bin", op: ">", left: count, right: zero, type: BOOL, loc };
    return { kind: "ternary", cond: heard, then: emit, else_: boolLit(false, loc), type: BOOL, loc };
  };
  if (superOf !== undefined) {
    // super.emit: the nearest override STRICTLY ABOVE the lexical class.
    const anc = emitOverrideAtOrAbove(superOf.base);
    if (!anc) return runtime(receiver, payload);
    ensureEmitSpec(L, anc, name, tuple);
    const callee = `%${anc.def.name}.${method}`;
    L.noteEdge(callee);
    return { kind: "call", callee, args: [L.upcastTo(receiver, anc.def.name), ...payload], type: BOOL, loc };
  }
  const above = emitOverrideAtOrAbove(info);
  const below: ClassInfo[] = [];
  collectEmitOverridesBelow(info, below);
  if (!above && below.length === 0) return runtime(receiver, payload);
  // Every override class an instance at this site could dispatch through
  // gets the event's specialization (descendants intercept via the vtable;
  // the super-forward chain above `above` is ensured as each body lowers).
  if (above) ensureEmitSpec(L, above, name, tuple);
  for (const c of below) ensureEmitSpec(L, c, name, tuple);
  if (above) {
    if (below.length > 0) {
      L.noteVirtualEdge(info, method);
      return { kind: "virtualCall", className: info.def.name, method, args: [receiver, ...payload], type: BOOL, loc };
    }
    const callee = `%${above.def.name}.${method}`;
    L.noteEdge(callee);
    return { kind: "call", callee, args: [L.upcastTo(receiver, above.def.name), ...payload], type: BOOL, loc };
  }
  // Overrides only strictly below: the interned dispatch helper.
  const recvT = receiver.type;
  const key = `emitter.emitDispatch:${typeKey(recvT)}:${name}`;
  let helper = L.arrHofHelpers.get(key);
  if (!helper) {
    helper = `%emitter.emitDispatch.${L.arrHofHelpers.size}`;
    L.arrHofHelpers.set(key, helper);
    const params: IrParam[] = [
      { localId: "r.0", name: "r", type: recvT },
      ...tuple.map((t, i) => ({ localId: `a${i}.0`, name: `a${i}`, type: t })),
    ];
    const locals: IrLocal[] = params.map((p) => ({ id: p.localId, name: p.name, type: p.type, mutable: false }));
    const rRef = (): IrExpr => ({ kind: "varRef", localId: "r.0", type: recvT, loc });
    const argRefs = (): IrExpr[] => tuple.map((t, i) => ({ kind: "varRef", localId: `a${i}.0`, type: t, loc }));
    const body: IrStmt[] = [];
    for (const o of topmostEmitOverridesBelow(info)) {
      const oT: IrType = { kind: "object", className: o.def.name };
      const down: IrExpr = { kind: "downcast", value: rRef(), type: oT, loc };
      const oBelow: ClassInfo[] = [];
      collectEmitOverridesBelow(o, oBelow);
      let target: IrExpr;
      if (oBelow.length > 0) {
        L.noteVirtualEdge(o, method);
        target = { kind: "virtualCall", className: o.def.name, method, args: [down, ...argRefs()], type: BOOL, loc };
      } else {
        const callee = `%${o.def.name}.${method}`;
        L.noteEdge(callee);
        target = { kind: "call", callee, args: [down, ...argRefs()], type: BOOL, loc };
      }
      body.push({
        kind: "if",
        cond: { kind: "instanceOf", value: rRef(), className: o.def.name, type: BOOL, loc },
        then: [{ kind: "return", value: target, loc }],
        else_: null,
        loc,
      });
    }
    body.push({ kind: "return", value: runtime(rRef(), argRefs()), loc });
    L.liftedFns.push({ name: helper, params, returnType: BOOL, locals, body, loc });
  }
  return { kind: "call", callee: helper, args: [receiver, ...payload], type: BOOL, loc };
}

/** Why a subclass member that shadows a RUNTIME-OWNED one is not a pure
 * super-delegation, or null when it is.
 *
 * The shape is a TYPE-ONLY override: a class re-declares an inherited
 * member for no reason but to give it a narrower TypeScript signature,
 * and the body forwards verbatim --
 *
 *     public on<K extends keyof EventMap>(event: K, l: EventMap[K]): this
 *     public on(event: string | symbol, l: (...a: unknown[]) => void): this
 *     public on(event: string | symbol, l: (...a: unknown[]) => void): this {
 *       return super.on(event, l)
 *     }
 *
 * -- which is the standard way to publish typed events over EventEmitter.
 * At runtime the wrapper does nothing: the call it makes is the call it
 * received. So the declaration is ERASED and the member keeps dispatching
 * into the runtime surface that owns it, which is exactly what the plain
 * inherited member would have done.
 *
 * Every condition below exists because breaking it would make the wrapper
 * observable: a different callee, reordered or synthesized arguments, an
 * async or generator wrapper (which changes the return value), or a
 * decorator (which can replace the method outright). */
export function superDelegationReason(member: ts.MethodDeclaration, name: string): string | null {
  if (!member.body) return "the declaration has no body";
  if (member.asteriskToken !== undefined) return "a generator wrapper does not forward the return value";
  for (const m of member.modifiers ?? []) {
    if (m.kind === ts.SyntaxKind.AsyncKeyword) return "an async wrapper answers a Promise, not the forwarded value";
    if (m.kind === ts.SyntaxKind.StaticKeyword) return "a static member shadows nothing on the instance";
    if (m.kind === ts.SyntaxKind.AbstractKeyword) return "abstract declarations have no body to forward";
    if (m.kind === ts.SyntaxKind.Decorator) return "a decorator can replace the method outright";
  }
  const stmts = member.body.statements;
  if (stmts.length !== 1) return "the body must be exactly `return super.<name>(...)`";
  const only = stmts[0]!;
  if (!ts.isReturnStatement(only) || only.expression === undefined) {
    return "the body must be exactly `return super.<name>(...)`";
  }
  const call = only.expression;
  if (!ts.isCallExpression(call)) return "the body must be exactly `return super.<name>(...)`";
  const callee = call.expression;
  if (
    !ts.isPropertyAccessExpression(callee) ||
    callee.expression.kind !== ts.SyntaxKind.SuperKeyword ||
    !ts.isIdentifier(callee.name)
  ) {
    return "the body must call through `super`";
  }
  // A wrapper that forwards to a DIFFERENT member is not a re-typing of
  // this one -- it is real behaviour.
  if (callee.name.text !== name) return `it forwards to 'super.${callee.name.text}', not 'super.${name}'`;
  if (call.arguments.length !== member.parameters.length) {
    return "the arguments must be the parameters, all of them, in order";
  }
  for (let i = 0; i < member.parameters.length; i++) {
    const p = member.parameters[i]!;
    const a = call.arguments[i]!;
    if (!ts.isIdentifier(p.name) || p.initializer !== undefined || (p.modifiers?.length ?? 0) > 0) {
      return "each parameter must be a plain identifier with no default and no modifier";
    }
    // A rest parameter has to be forwarded as a spread, and a plain one
    // as itself -- crossing the two changes the argument list.
    if (p.dotDotDotToken !== undefined) {
      if (!ts.isSpreadElement(a) || !ts.isIdentifier(a.expression) || a.expression.text !== p.name.text) {
        return "a rest parameter must be forwarded as `...` of itself";
      }
    } else if (!ts.isIdentifier(a) || a.text !== p.name.text) {
      return "the arguments must be the parameters, all of them, in order";
    }
  }
  return null;
}

/** Whether a class member that shadows a runtime-owned one can be ERASED:
 * it is a method, and the IMPLEMENTATION it belongs to is a pure
 * super-delegation (superDelegationReason).
 *
 * Overload SIGNATURES arrive here too and carry no body of their own. They
 * declare nothing at runtime, so what decides them is the implementation —
 * the declaration that would actually run — which is why this looks that
 * one up instead of answering "no body". */
export function erasableSuperDelegation(
  decl: ts.ClassLikeDeclaration,
  member: ts.ClassElement,
  name: string,
): boolean {
  if (!ts.isMethodDeclaration(member)) return false;
  const impl = member.body
    ? member
    : decl.members.find(
        (m): m is ts.MethodDeclaration =>
          ts.isMethodDeclaration(m) && m.body !== undefined &&
          m.name !== undefined && ts.isIdentifier(m.name) && m.name.text === name,
      );
  return impl !== undefined && superDelegationReason(impl, name) === null;
}

/* ══ THE BOUND-EMIT DISPATCHER ═══════════════════════════════════════════
 *
 * `emitEvent: this.emit.bind(this)` inside an object literal — the
 * coordinator idiom that hands a class's emit to a collaborator through a
 * generic key-map field:
 *
 *     interface Runtime {
 *       emitEvent: <K extends keyof EvMap>(e: K, ...a: Parameters<EvMap[K]>) => void
 *     }
 *
 * The member read alone has no answer (lower-exprs' EventEmitter-as-a-VALUE
 * fence says why): each event carries its OWN payload tuple, so no single
 * function value exists to take the address of. What DOES exist is a
 * function that names the events itself. This builds it: one arm per event
 * the slot can reach, each arm emitting with a STATIC name, so every event
 * keeps its own tuple and the name dispatch lives in the generated switch.
 *
 * TWO FACTS DECIDE WHETHER THE FALLTHROUGH IS EXACT.
 *
 * (1) WHICH NAMES CAN REACH THIS SLOT. The event table is program-global —
 *     every emitter class shares the %EventEmitter root — so it also holds
 *     events of OTHER emitters (a transport's frame_in/node_in), which this
 *     slot can never name. Asking the table alone would fence the whole
 *     dispatcher over them. The slot's own signature answers precisely: the
 *     literals of `K`'s CONSTRAINT are exactly the names a caller may pass.
 *
 * (2) WHAT A NAME WITHOUT AN ARM DOES. A key in that set with no table
 *     entry is named by no emit and no listener anywhere in the program, so
 *     emitting it is a runtime no-op — Node's exact semantics, and the
 *     fallthrough's. Every key that IS in the table must get an arm, or the
 *     dispatcher would swallow an observed event; a key that cannot be
 *     compiled into one therefore fences the WHOLE dispatcher, and the read
 *     keeps its existing diagnostic.
 *
 * The payload conversion is what a slot costs: the field's rest parameter
 * maps to `array<U>` where U is the FLATTENED union of every handler's
 * every position (mapParametersAliasOverBoundKey — an element that is
 * itself a union contributes its arms, not itself). So a position whose
 * event tuple is one of U's arms extracts with a plain `unionNarrow`, and a
 * position whose tuple type is itself a UNION is absent from U and needs a
 * nested convert. Only the first is built here; the second fences, which is
 * why the whole thing is arm-by-arm gated rather than best-effort. */

/** The event names a bound-emit slot can ever be handed, plus the key map
 * they index — read from the type parameter's constraint in the slot's own
 * signature (`<K extends keyof EvMap>`). This is NOT a second walk of
 * `Parameters<M[K]>`: it enumerates the literals of `keyof EvMap`, which is
 * the set of names the caller is allowed to pass. Null for any other
 * spelling (a constraint that is not `keyof <named type>`, a non-literal
 * key, more than one type parameter), which declines the dispatcher. */
function boundEmitKeySet(L: Lowerer, ctxTs: ts.Type): { keys: string[]; map: ts.Type } | null {
  const sigs = L.checker.getCallSignatures(ctxTs);
  if (sigs.length !== 1) return null;
  return keySetOfSignature(L, sigs[0]!);
}

/** The same read over an OVERLOADED member (`emit` by default; the subscribe
 * dispatcher passes `on`/`off`/`once`): the class's own declaration carries
 * the typed arm and the forwarding arm side by side, and the typed arm is the
 * one carrying `<K extends keyof M>`. First arm that has it wins — a class
 * declares at most one event map, and the forwarding arm has no type
 * parameter at all, so there is nothing to choose between. */
function emitterClassKeySet(
  L: Lowerer,
  member: ts.Expression,
  info: ClassInfo,
  name = "emit",
): { keys: string[]; map: ts.Type } | null {
  const fromType = ((): { keys: string[]; map: ts.Type } | null => {
    let t: ts.Type;
    try {
      t = L.typeOf(member);
    } catch {
      return null;
    }
    for (const sig of L.checker.getCallSignatures(t)) {
      const found = keySetOfSignature(L, sig);
      if (found !== null) return found;
    }
    return null;
  })();
  if (fromType !== null) return fromType;
  // The receiver's STATIC type may be a generic interface whose constraint is
  // `keyof (M & TPluginEvents)` — the plugin-extensible client surface zapo
  // publishes. Its keys do not enumerate while the type parameter is open,
  // but the VALUE behind it is one class, and that class's own `emit`
  // declares the closed map. Walk the base chain: the declaring class may be
  // an ancestor of the receiver's.
  for (let c: ClassInfo | null = info; c; c = c.base) {
    for (const m of c.decl?.members ?? []) {
      if (!ts.isMethodDeclaration(m)) continue;
      if (m.name === undefined || !ts.isIdentifier(m.name) || m.name.text !== name) continue;
      let sig: ts.Signature | undefined;
      try {
        sig = L.checker.getSignatureFromDeclaration(m);
      } catch {
        sig = undefined;
      }
      if (sig === undefined) continue;
      const found = keySetOfSignature(L, sig);
      if (found !== null) return found;
    }
  }
  return null;
}

function keySetOfSignature(L: Lowerer, sig: ts.Signature): { keys: string[]; map: ts.Type } | null {
  const decl = L.checker.signatureDeclaration(sig);
  if (decl === undefined || !ts.isFunctionLike(decl)) return null;
  const tps = decl.typeParameters;
  if (tps === undefined || tps.length !== 1) return null;
  const constraint = tps[0]!.constraint;
  if (constraint === undefined || !ts.isTypeOperatorNode(constraint)) return null;
  if (constraint.operator !== ts.SyntaxKind.KeyOfKeyword) return null;
  let keysT: ts.Type;
  let map: ts.Type;
  try {
    keysT = L.checker.getTypeFromTypeNode(constraint);
    map = L.checker.getTypeFromTypeNode(constraint.type);
  } catch {
    return null;
  }
  const keys: string[] = [];
  for (const k of keysT.isUnionType() ? ts.constituentTypes(keysT) : [keysT]) {
    if (!k.isStringLiteralType()) return null;
    keys.push(k.value);
  }
  return keys.length > 0 ? { keys, map } : null;
}

/** How many arguments the key map declares for `key`, SYNTACTICALLY — one
 * symbol lookup and a walk of named aliases, never a signature query (that
 * pulls the whole payload across the facade's synchronous channel, which on
 * a wide event map kills the sidecar: the same discipline
 * mapParametersAliasOverBoundKey keeps).
 *
 * The dispatcher needs it because the slot hands the arms ONE array, built
 * by the caller from `Parameters<EvMap[K]>` — so the map's arity is the
 * array's length, and an event tuple longer than that would index past its
 * end. Every armed event must match it exactly. */
function keyMapArity(L: Lowerer, map: ts.Type, key: string): number | null {
  const prop = L.checker.getPropertyOfType(map, key);
  if (prop === undefined) return null;
  const decl = L.checker.valueDeclarationOf(prop);
  if (decl === undefined || !ts.isPropertySignature(decl)) return null;
  const fn = handlerFnTypeNodeOf(decl.type, L.checker);
  if (fn === null || fn.parameters.some((p) => p.dotDotDotToken !== undefined)) return null;
  return fn.parameters.length;
}

/** The catchable TypeError a payload-array extraction throws when the slot
 * does not hold what the event's tuple says it holds — divergence 38's
 * lying-assertion stance, worded like narrowedArmHelper's so the family
 * reads as one thing. Node has no equivalent: it hands the listener the
 * wrong object and lets the reads answer undefined. */
function notInTarget(L: Lowerer, from: IrType, to: IrType, loc: SrcLoc): IrStmt {
  return strandTrap(
    `a '${L.fmt(from)}' payload is not representable as '${L.fmt(to)}' ` +
      `(an emit named an event whose payload array held a different tuple)`,
    loc,
  );
}

/** The wording the dispatcher's checked extractions carry — what a failing
 * payload claim actually was. */
const EMIT_NOTE = "an emit named an event whose payload array held a different tuple";

/** `u->tag == t0 || u->tag == t1 || …` over an admissible tag set. */
function anyTagTest(from: IrType & { kind: "union" }, v: () => IrExpr, tags: number[], loc: SrcLoc): IrExpr {
  const one = (t: number): IrExpr => ({ kind: "unionIsTag", unionId: from.unionId, tag: t, negated: false, value: v(), type: BOOL, loc });
  return tags.slice(1).reduce<IrExpr>((acc, t) => ({ kind: "logical", op: "||", left: acc, right: one(t), type: BOOL, loc }), one(tags[0]!));
}

/** The payload-array extraction for one position, CHECKED — the general
 * `checkedArmHelper`, which is narrowedArmHelper for an ordinary arm and a
 * wider-guarded `%union.arm.<n>` for a class position whose descendants are
 * separate arms of the element union.
 *
 * A subclass value in a base-class position is what the runtime layout
 * supports as well as what tsc admits (probe e05 — `emit('alpha', new
 * Dog(…))` against `alpha: (a: Animal) => void` — agrees with Node byte for
 * byte), while a WIDER RECORD in a narrower record's position is neither
 * (e01 segfaults on it, e03 answers the wrong string). That asymmetry lives
 * in admissibleArmTags now, because the filter re-tag needs exactly the
 * same rule.
 *
 * Null when the extraction has no checked form (a UNIT arm — no payload to
 * misread); the caller keeps the bare narrow there. */
function payloadArmHelper(L: Lowerer, from: IrType & { kind: "union" }, want: IrType, loc: SrcLoc): string | null {
  return L.checkedArmHelper(from.unionId, want, loc, EMIT_NOTE);
}

/** The NESTED convert a union payload needs: `%emit.regroup.<n>(v: U) → T`.
 *
 * The slot's element union U holds the event union T's ARMS — the mapping
 * flattened them in, and an arm that is itself a union is rejected outright,
 * so T is never one of U's own arms and no single unionNarrow can extract
 * it. What IS true is that every arm of T sits in U by itself, which makes
 * the value reachable arm by arm: test U's tag, extract that arm, re-wrap it
 * under T's own tag.
 *
 * The LAST arm is TAG-TESTED too, and a value carrying none of T's arms
 * throws the catchable TypeError. It used to be an unconditional tail on
 * the grounds that "the caller's own type says the value is a T" — but the
 * value arrives out of the dispatcher's PAYLOAD ARRAY, which the caller
 * filled, and U carries every armed event's arms (131 of them in zapo)
 * while T carries two. A tail believes the caller about which of those 131
 * is in the slot, and a wrong one is peeked through T's last arm: a record
 * of the wrong shape, returned with no diagnostic. It is also invisible to
 * a scope-walking analyser, which credits the tail as proven-by-exclusion
 * because the arms above it return — proof only when U's arms are exactly
 * T's, which is precisely the case this helper exists BECAUSE it is not.
 *
 * Ownership: unionNarrow hands back a +1 payload and unionWrap MOVES it into
 * the fresh box, so the arm value is never double-owned and the result is
 * the one +1 the call site releases. A UNIT arm carries no payload at all
 * (the wrap yields the interned immortal instance), so it skips the narrow —
 * which would be an emitter error against a unit arm.
 *
 * Interned per (U, T). Null when any arm of T is missing from U, which
 * fences the whole dispatcher through the caller. */
function unionRegroupHelper(
  L: Lowerer,
  from: IrType & { kind: "union" },
  to: IrType & { kind: "union" },
  loc: SrcLoc,
): string | null {
  const toArms = L.unions.get(to.unionId)?.arms;
  if (toArms === undefined || toArms.length === 0) return null;
  const tags = toArms.map((a) => L.armTag(from.unionId, a));
  if (tags.some((t) => t < 0)) return null;
  const key = `emitregroup:${typeKey(from)}:${typeKey(to)}`;
  const existing = L.widthHelpers.get(key);
  if (existing !== undefined) return existing;
  const name = `%emit.regroup.${L.widthHelpers.size}`;
  L.widthHelpers.set(key, name);
  const v = (): IrExpr => ({ kind: "varRef", localId: "v.0", type: from, loc });
  const regrouped = (i: number): IrExpr => {
    const arm = toArms[i]!;
    const payload: IrExpr = isUnitType(arm)
      ? { kind: "unitLit", unit: arm.kind === "nullT" ? "null" : "undefined", type: arm, loc }
      : { kind: "unionNarrow", unionId: from.unionId, tag: tags[i]!, value: v(), type: arm, loc };
    return { kind: "unionWrap", unionId: to.unionId, tag: i, value: payload, type: to, loc };
  };
  const body: IrStmt[] = [];
  for (let i = 0; i < toArms.length - 1; i++) {
    body.push({
      kind: "if",
      cond: { kind: "unionIsTag", unionId: from.unionId, tag: tags[i]!, negated: false, value: v(), type: BOOL, loc },
      then: [{ kind: "return", value: regrouped(i), loc }],
      else_: null,
      loc,
    });
  }
  // The last arm's own test, as a NEGATED guard with a throwing body — the
  // shape keeps the unconditional `return` below as the function's one exit
  // (no unreachable value to invent for a throwing tail).
  const lastArm = toArms[toArms.length - 1]!;
  const lastTags = L.admissibleArmTags(from.unionId, lastArm);
  body.push({
    kind: "if",
    cond: { kind: "unary", op: "!", operand: anyTagTest(from, v, lastTags.length > 0 ? lastTags : [tags[toArms.length - 1]!], loc), type: BOOL, loc },
    then: [notInTarget(L, from, to, loc)],
    else_: null,
    loc,
  });
  body.push({ kind: "return", value: regrouped(toArms.length - 1), loc });
  L.liftedFns.push({
    name,
    params: [{ localId: "v.0", name: "v", type: from }],
    returnType: to,
    locals: [{ id: "v.0", name: "v", type: from, mutable: false }],
    body,
    loc,
  });
  return name;
}


/** `X.emit.bind(X)` against a LOOSE emit surface — the plugin-context shape
 *
 *     readonly emit: (event: string | symbol, ...args: unknown[]) => boolean
 *
 * which the type mapping renders as `(string | symbol, ONE dyn payload) →
 * bool`: the rest parameter collapses to a single dyn slot, so the surface
 * can only ever carry one payload, and the event parameter admits symbols
 * that name no compiled event.
 *
 * It is the SAME dispatcher idea as the key-map one, over a slot that carries
 * none of the key-map's information, so everything it needs comes from
 * elsewhere and every part of it is gated:
 *
 *   * the KEY SET is the receiver CLASS's own declared event map, read off
 *     its `emit` overload's `<K extends keyof M>` — the events this emitter
 *     declares, which is exactly the set a holder of the surface may name.
 *     NOT the program's registration set: that carries every OTHER emitter's
 *     events too (zapo's untyped `WaNodeTransport` registers a two-payload
 *     `node_in`), and an event this class cannot emit has no business
 *     shaping this class's dispatcher;
 *   * each armed event's DECLARED arity must be at most one, because the
 *     surface has one payload slot. An event the map declares wider is
 *     unreachable through this value — the mapped func type has nowhere to
 *     put the second argument — so the whole dispatcher declines rather than
 *     silently dropping it;
 *   * the payload extraction is the CHECKED one (`dynCheck`, the machinery
 *     `x as T` uses), so a caller who pairs the wrong name with the wrong
 *     payload gets a catchable TypeError, not another event's struct;
 *   * a name that is not one of the arms falls through to `false`, which is
 *     what Node answers for an event with no listeners, and what the
 *     listenerless no-op already compiles a direct emit of such a name to.
 *
 * A SYMBOL name reaches the same fallthrough. Event names must be
 * compile-time string literals for any emit to lower at all (eventNameOf), so
 * no compiled listener bucket is reachable by a symbol and answering `false`
 * is the honest result rather than a guess. */
function looseEmitDispatcher(
  L: Lowerer,
  call: ts.CallExpression,
  methodAccess: ts.PropertyAccessExpression,
  info: ClassInfo,
  recvClass: string,
  slot: IrType & { kind: "func" },
  ctxTs: ts.Type,
  why: (r: string) => null,
): IrExpr | null {
  const loc = locOf(call);
  const nameT = slot.params[0]!;
  const payloadT = slot.params[1]!;
  if (payloadT.kind !== "dyn") return why(`the loose slot's payload parameter is '${L.fmt(payloadT)}'`);
  const retsBool = slot.ret.kind === "bool";
  if (!retsBool && slot.ret.kind !== "void") return why(`the loose slot returns '${L.fmt(slot.ret)}'`);
  // `string`, or the `string | symbol` union the Node typings spell.
  let strTag = -1;
  if (nameT.kind === "union") {
    strTag = L.armTag(nameT.unionId, STRING);
    if (strTag < 0) return why(`the loose slot's event parameter is '${L.fmt(nameT)}'`);
  } else if (nameT.kind !== "string") {
    return why(`the loose slot's event parameter is '${L.fmt(nameT)}'`);
  }
  // Is the payload parameter a REST? Both spellings map to the same single
  // dyn — `(event: E, ...args: unknown[])` and `(event: E, payload: unknown)`
  // are indistinguishable in the IR — and they mean different things at the
  // ABI: a rest call PACKS its trailing arguments into one dyn array, so the
  // event's payload is that array's element 0, while a plain parameter IS the
  // payload. Getting this wrong is a wrong VALUE, not a fence (the dynCheck
  // catches it only because a record and an array differ), so it is read off
  // the declaration rather than guessed.
  const restPacked = ((): boolean | null => {
    const sigs = L.checker.getCallSignatures(ctxTs);
    if (sigs.length !== 1) return null;
    const decl = L.checker.signatureDeclaration(sigs[0]!);
    if (decl === undefined || !ts.isFunctionLike(decl) || decl.parameters.length !== 2) return null;
    return decl.parameters[1]!.dotDotDotToken !== undefined;
  })();
  if (restPacked === null) return why("the loose slot's payload parameter has no plain declaration");
  const keySet = emitterClassKeySet(L, methodAccess, info);
  if (keySet === null) return why("the receiver class declares no 'keyof' event map on its own emit");
  const table = emitterEvents(L);
  const classMap = declaredEventMap(L, info);

  const arms: { name: string; tuple: IrType[] }[] = [];
  for (const key of keySet.keys) {
    const sig = sigAt(table, evTableKey(info, key));
    // Named by no emit and no listener in the whole program: emitting it is
    // a no-op, which is exactly what the fallthrough does.
    if (!sig) continue;
    if (key === "error" || META_EVENTS.has(key)) return why(`'${key}' carries a forced tuple`);
    if (sig.conflict) return why(`'${key}' has conflicting argument types`);
    if (sig.dynListener) return why(`'${key}' has a dyn-flavored listener`);
    if (streamForcedTuple(L, info, key) !== null) return why(`'${key}' is a stream event`);
    const arity = keyMapArity(L, keySet.map, key);
    if (arity === null) return why(`the key map does not spell '${key}' plainly`);
    if (arity > 1) return why(`'${key}' declares ${arity} payload arguments where the loose slot has one`);
    // `slotTuple`'s rule, for the same reason the key-map dispatcher takes
    // it: the LOOSE slot is the third way an emit reaches an event without
    // the syntactic scan seeing it, so if it kept truncating to the table's
    // listener-derived prefix it would supply fewer arguments than the
    // subscribe dispatcher registers a listener to read.
    const tuple = slotTuple(L, sig, key, classMap) ?? sig.tuple;
    if (tuple.length > 1) return why(`'${key}' unifies to ${tuple.length} arguments where the loose slot has one`);
    const want = tuple[0];
    if (
      want !== undefined && want.kind !== "dyn" &&
      !canDynCheckTo(want, (id) => L.shapes.get(id), (id) => L.unions.get(id))
    ) {
      return why(`'${key}' carries '${L.fmt(want)}', which a dyn payload cannot be checked into`);
    }
    arms.push({ name: key, tuple });
  }
  // ZERO arms is a legitimate dispatcher, unlike the key-map one: every name
  // then falls through to `false`, which is exactly what Node answers for an
  // event nobody listens to — the listenerless no-op's stance, reached
  // through a value instead of a direct call.

  const ikey = `emitloose:${recvClass}:${restPacked ? "rest" : "one"}:${typeKey(slot)}`;
  let fname = L.widthHelpers.get(ikey);
  if (fname === undefined) {
    fname = `%emit.loose.${L.widthHelpers.size}`;
    L.widthHelpers.set(ikey, fname);
    const selfT: IrType = { kind: "object", className: recvClass };
    const locals: IrLocal[] = [
      { id: "self.0", name: "self", type: selfT, mutable: false, boxed: true },
      { id: "ev.0", name: "ev", type: nameT, mutable: false },
      { id: "p.0", name: "p", type: DYN, mutable: false },
    ];
    const body: IrStmt[] = [];
    const evRaw = (): IrExpr => ({ kind: "varRef", localId: "ev.0", type: nameT, loc });
    let evStr: () => IrExpr = evRaw;
    if (nameT.kind === "union") {
      // A symbol (or any other arm) names no compiled event: answer like an
      // event with no listeners rather than narrowing a value that is not a
      // string.
      body.push({
        kind: "if",
        cond: {
          kind: "unionIsTag", unionId: nameT.unionId, tag: strTag, negated: true,
          value: evRaw(), type: BOOL, loc,
        },
        then: [{ kind: "return", value: retsBool ? boolLit(false, loc) : null, loc }],
        else_: null,
        loc,
      });
      locals.push({ id: "evs.0", name: "evs", type: STRING, mutable: false });
      body.push({
        kind: "varDecl",
        localId: "evs.0",
        init: { kind: "unionNarrow", unionId: nameT.unionId, tag: strTag, value: evRaw(), type: STRING, loc },
        loc,
      });
      evStr = (): IrExpr => ({ kind: "varRef", localId: "evs.0", type: STRING, loc });
    }
    for (const arm of arms) {
      const self: IrExpr = { kind: "varRef", localId: "self.0", type: selfT, loc };
      const payload: IrExpr[] = [];
      const want = arm.tuple[0];
      if (want !== undefined) {
        const raw: IrExpr = { kind: "varRef", localId: "p.0", type: DYN, loc };
        // A rest call packed its trailing arguments into one dyn array; the
        // event's single payload is that array's element 0 (the dyn keyed
        // read every dyn indexing already uses, with the canonical string
        // key JS itself would form).
        const read: IrExpr = restPacked
          ? { kind: "dynKeyGet", key: strLit("0", loc), value: raw, type: DYN, loc }
          : raw;
        payload.push(want.kind === "dyn" ? read : { kind: "dynCheck", value: read, type: want, loc });
      }
      const dispatch = emitDispatchExpr(L, info, arm.name, arm.tuple, self, payload, undefined, loc);
      body.push({
        kind: "if",
        cond: { kind: "strEq", negated: false, left: evStr(), right: strLit(arm.name, loc), type: BOOL, loc },
        then: retsBool
          ? [{ kind: "return", value: dispatch, loc }]
          : [{ kind: "exprStmt", expr: dispatch, loc }, { kind: "return", value: null, loc }],
        else_: null,
        loc,
      });
    }
    body.push({ kind: "return", value: retsBool ? boolLit(false, loc) : null, loc });
    L.liftedFns.push({
      name: fname,
      params: [
        { localId: "ev.0", name: "ev", type: nameT },
        { localId: "p.0", name: "p", type: DYN },
      ],
      returnType: slot.ret,
      captures: [{ localId: "self.0", name: "self", type: selfT }],
      locals,
      body,
      loc,
    });
  }
  const recv = L.lowerExpr(methodAccess.expression);
  if (recv.type.kind !== "object") return why(`the lowered receiver is '${L.fmt(recv.type)}'`);
  const ctx = L.ctx;
  const count = ctx.localCounters.get("%bmrecv") ?? 0;
  ctx.localCounters.set("%bmrecv", count + 1);
  const recvId = `%bmrecv.${count}`;
  ctx.locals.push({ id: recvId, name: "%bmrecv", type: recv.type, mutable: false, boxed: true });
  if (process.env["SCRIPTC_BEMIT_WHY"] !== undefined) {
    console.error(`[bemit] BUILT-LOOSE ${fname} for ${recvClass}: ${arms.map((a) => a.name).join(",")}`);
  }
  return {
    kind: "seqExpr",
    stmts: [{ kind: "varDecl", localId: recvId, init: recv, loc }],
    result: { kind: "closure", fnName: fname, captures: [recvId], type: slot, loc },
    type: slot,
    loc,
  };
}

/** `X.emit.bind(X)` against a generic key-map slot: the dispatcher, or null
 * when any part of the shape above does not hold (the caller then keeps the
 * existing member-as-a-value diagnostic, which names the real gap). */
export function boundEmitDispatcher(
  L: Lowerer,
  call: ts.CallExpression,
  methodAccess: ts.PropertyAccessExpression,
): IrExpr | null {
  const why = (r: string): null => {
    if (process.env["SCRIPTC_BEMIT_WHY"] !== undefined) {
      const l = locOf(call);
      console.error(`[bemit] ${l.file}@${l.start} ${r}`);
    }
    return null;
  };
  if (methodAccess.name.text !== "emit") return null;
  let recvIr: IrType | null;
  try {
    recvIr = L.mapTypeOf(L.typeOf(methodAccess.expression));
  } catch {
    return why("the receiver's type does not resolve");
  }
  if (recvIr?.kind !== "object") return why(`the receiver maps to '${recvIr ? L.fmt(recvIr) : "nothing"}'`);
  const info = L.classes.get(recvIr.className);
  if (!info || !emitterRooted(L, info)) return why("the receiver is not emitter-rooted");
  let ctxTs = L.checker.getContextualType(call);
  // `X.emit.bind(X) as unknown as Slot` — the cast every consumer of a LOOSE
  // plugin surface writes, because the bound value's own type does not fit
  // the surface's. tsc gives the inner expression the contextual type
  // `unknown`, which erases the destination the program actually named. Walk
  // the assertion chain and take the OUTERMOST asserted type: that is the
  // slot the value lands in, and it is what the author wrote down.
  if (ctxTs === undefined || L.mapTypeOf(ctxTs)?.kind !== "func") {
    let outer: ts.Node = call;
    while (
      ts.isParenthesizedExpression(outer.parent) ||
      ts.isAsExpression(outer.parent) ||
      ts.isTypeAssertion(outer.parent)
    ) {
      outer = outer.parent;
    }
    if (outer !== call && ts.isExpression(outer)) {
      try {
        const asserted = L.typeOf(outer);
        if (L.mapTypeOf(asserted)?.kind === "func") ctxTs = asserted;
      } catch { /* keep the contextual type */ }
    }
  }
  if (ctxTs === undefined) return why("the bind site has no contextual type");
  const slot = L.mapTypeOf(ctxTs);
  if (slot?.kind !== "func") {
    if (process.env["SCRIPTC_BEMIT_WHY"] !== undefined) {
      console.error(`[bemit] CTXTS ${L.checker.typeToString(ctxTs).slice(0, 200)}`);
    }
    return why(`the slot maps to '${slot ? L.fmt(slot) : "nothing"}'`);
  }
  // The one shape a key-map slot wears once its type parameter is erased to
  // its constraint: (name, payload array) → void.
  if (process.env["SCRIPTC_BEMIT_WHY"] !== undefined) console.error(`[bemit] SLOTKEY ${typeKey(slot)}`);
  if (slot.rest === true || slot.params.length !== 2) return why(`the slot takes ${slot.params.length} parameters (rest=${String(slot.rest === true)})`);
  const nameT = slot.params[0]!;
  const argsT = slot.params[1]!;
  // The LOOSE surface: one dyn payload slot instead of a payload array, and
  // no key-map constraint anywhere in the type.
  if (argsT.kind === "dyn") return looseEmitDispatcher(L, call, methodAccess, info, recvIr.className, slot, ctxTs, why);
  if (nameT.kind !== "string") return why(`the slot's event parameter is '${L.fmt(nameT)}'`);
  if (argsT.kind !== "array") return why(`the slot's payload parameter is '${L.fmt(argsT)}'`);
  if (slot.ret.kind !== "void") return why(`the slot returns '${L.fmt(slot.ret)}'`);
  const keySet = boundEmitKeySet(L, ctxTs);
  if (keySet === null) return why("the slot's type parameter has no enumerable keyof constraint");
  const elem = argsT.elem;
  const table = emitterEvents(L);
  const classMap = declaredEventMap(L, info);
  const loc = locOf(call);

  /** One position's extraction from the payload array — TAG-CHECKED.
   *
   * The array is the CALLER's, not the compiler's: the slot's signature is
   * `<K extends keyof M>(name: K, ...args: Parameters<M[K]>)`, so the pair
   * (name, payload) is bound by tsc's generic instantiation and by nothing
   * the runtime performed. The dispatcher tests the NAME (strEq against
   * each armed event) and used to take the payload's arm on that test's
   * word — but `args` is filled by whoever holds the bound function, and
   * the element union carries every armed event's arms at once. A pair
   * that does not match (an `any`-typed forwarder, a cast, a plugin edge
   * that assembles the array itself) then peeks one event's payload
   * through another's struct: two same-width records answer the wrong
   * field with no diagnostic, and a narrower one runs off its allocation.
   *
   * So the extraction goes through narrowedArmHelper — the same checked
   * machinery `x!` and the checker-narrowing bridges already use, marked
   * `narrowBridge` so every predicate that has to see the read underneath
   * (purity, the two instanceof folds, the volatile env read, integer
   * refinement's six transparency points) answers exactly as it did for
   * the unionNarrow. Where the pair is honest the check always passes:
   * zapo's QR arrives through this path — the dispatcher's `auth_qr` arm —
   * and the helper it calls walks 130 other arms of a 131-arm element
   * union before falling through to the one it wanted.
   *
   * The bare unionNarrow stays only where the helper declines — a UNIT
   * arm, which carries no payload to misread. */
  const convert = (want: IrType, i: number): IrExpr | null => {
    const read: IrExpr = {
      kind: "arrayGet",
      arr: { kind: "varRef", localId: "args.0", type: argsT, loc },
      index: { kind: "numLit", value: i, type: F64, loc },
      type: elem,
      loc,
    };
    if (typeEquals(elem, want)) return read;
    if (elem.kind === "union") {
      const tag = L.armTag(elem.unionId, want);
      if (tag >= 0) {
        const helper = payloadArmHelper(L, elem, want, loc);
        if (helper !== null) {
          return { kind: "call", callee: helper, args: [read], type: want, narrowBridge: true, loc };
        }
        return { kind: "unionNarrow", unionId: elem.unionId, tag, value: read, type: want, loc };
      }
      // A tuple type that is itself a UNION is never one of the element
      // union's arms — the mapping flattened it away — so it takes the
      // nested convert instead of a single narrow.
      if (want.kind === "union") {
        const helper = unionRegroupHelper(L, elem, want, loc);
        if (helper !== null) return { kind: "call", callee: helper, args: [read], type: want, loc };
      }
    }
    // A DYN tuple position, and dyn is not a MISSING arm of the payload
    // union -- it is the ABSENCE of a static arm, so armTag can only ever
    // miss it and every branch above declines. The arm loop turns that
    // decline into `return why(...)`, which abandons the WHOLE dispatcher,
    // so ONE untyped event took `WaClient`'s `this.emit.bind(this)` down
    // with it and the constructor fell back to the emit-as-a-value fence.
    // That is the same all-or-nothing coupling the arity comment below
    // already unpicked once, reached from a different premise: mergeEmit
    // records dyn for an event NOTHING in the program typed, which is a
    // tuple where there used to be no table entry at all.
    //
    // What the arm owes such an event is a BOXED payload, and that is not
    // a concession: the tuple is dyn precisely because the bucket holds dyn
    // adapters -- an unannotated listener -- and a dyn adapter reads a dyn.
    // The slot's array element has a static type, so `dynFrom` (the node
    // this file's own checked-dynamic listener path uses at its boundary)
    // is the conversion. It cannot silently widen a TYPED event: mergeEmit
    // never rewrites a tuple that already exists, so a dyn position here
    // was never pinned by a listener or by another emit.
    //
    // And it STRICTLY IMPROVES on the shape it replaces. Before the dyn
    // tuple existed such an event had no table entry at all, the arm loop
    // skipped the key outright, and an emit of that name THROUGH the bound
    // value was a silent NO-OP. The arm now runs.
    if (
      want.kind === "dyn" &&
      (isUnitType(elem) || canConvertToDyn(elem, (id) => L.shapes.get(id), (id) => L.unions.get(id)))
    ) {
      return { kind: "dynFrom", value: read, type: DYN, loc };
    }
    return null;
  };

  const arms: { name: string; tuple: IrType[]; payload: IrExpr[] }[] = [];
  for (const key of keySet.keys) {
    const sig = sigAt(table, evTableKey(info, key));
    // Named by no emit and no listener in the whole program: emitting it is
    // a no-op, which is exactly what the fallthrough does.
    if (!sig) continue;
    // 'error' THROWS its payload when unobserved, and the meta events are
    // fired by the runtime itself — neither is a plain per-name emit.
    if (key === "error" || META_EVENTS.has(key)) return why(`'${key}' carries a forced tuple`);
    if (sig.conflict) return why(`'${key}' has conflicting argument types`);
    // A dyn-flavored listener registered through the boxing adapter; its
    // bucket has no one static tuple to build an arm against.
    if (sig.dynListener) return why(`'${key}' has a dyn-flavored listener`);
    if (streamForcedTuple(L, info, key) !== null) return why(`'${key}' is a stream event`);
    const arity = keyMapArity(L, keySet.map, key);
    if (arity === null) return why(`the key map does not spell '${key}' plainly`);
    // The gate is the ARRAY's end, not equality. The slot hands the arms one
    // payload array the caller filled from `Parameters<EvMap[K]>`, so the key
    // map's arity is that array's LENGTH: a tuple LONGER than it would index
    // past the allocation, and that is the one shape this must refuse.
    //
    // A tuple SHORTER than the map's arity is the ordinary state of a typed
    // events library, not a defect. The program-wide table unifies an event's
    // tuple from the `.emit(` and `.on(` sites the syntactic scan can see, and
    // an emit routed THROUGH this very slot — `runtime.emitEvent('e', payload)`,
    // a call on a function-typed field — is not one of them. So a consumer who
    // registers `client.on('debug_privacy_token', () => …)`, a listener that
    // ignores its payload, leaves that event's tuple at ZERO while the map
    // declares one; demanding equality then declined the WHOLE dispatcher, and
    // `WaClient`'s own `this.emit.bind(this)` fell back to the emit-as-a-value
    // fence — a library constructor re-lowering because a consumer added a
    // listener, which is the exact coupling this file exists to avoid.
    //
    // Dropping the trailing slots WAS what this did, on the argument that the
    // table's tuple is the maximum over every listener in the program. The
    // subscribe dispatcher made that argument false — a listener registered
    // THROUGH a slot is as invisible to the scan as an emit through one — so
    // the length both sides speak now comes from `slotTuple`: the recorded
    // tuple whenever a real emit pinned it, and otherwise the class's own
    // declaration, extended past whatever prefix the direct listeners
    // reached. The values in slots no listener reads are the caller's to
    // release, and the array owns them exactly as before.
    const emitTuple = slotTuple(L, sig, key, classMap) ?? sig.tuple;
    if (emitTuple.length > arity) {
      return why(`'${key}' unifies to ${emitTuple.length} arguments where the key map declares ${arity}`);
    }
    const payload: IrExpr[] = [];
    for (let i = 0; i < emitTuple.length; i++) {
      const c = convert(emitTuple[i]!, i);
      if (c === null) return why(`'${key}' position ${i} is '${L.fmt(emitTuple[i]!)}', not an arm of the slot's payload`);
      payload.push(c);
    }
    arms.push({ name: key, tuple: emitTuple, payload });
  }
  if (arms.length === 0) return why("no reachable event has a listener");

  // INTERNED per (receiver class, slot signature): the same field filled
  // from two constructors is one function.
  const ikey = `emitbound:${recvIr.className}:${typeKey(slot)}`;
  let fname = L.widthHelpers.get(ikey);
  if (fname === undefined) {
    fname = `%emit.bound.${L.widthHelpers.size}`;
    L.widthHelpers.set(ikey, fname);
    const selfT: IrType = { kind: "object", className: recvIr.className };
    const body: IrStmt[] = [];
    for (const arm of arms) {
      const self: IrExpr = { kind: "varRef", localId: "self.0", type: selfT, loc };
      const dispatch = emitDispatchExpr(L, info, arm.name, arm.tuple, self, arm.payload, undefined, loc);
      body.push({
        kind: "if",
        cond: {
          kind: "strEq",
          negated: false,
          left: { kind: "varRef", localId: "ev.0", type: STRING, loc },
          right: strLit(arm.name, loc),
          type: BOOL,
          loc,
        },
        then: [{ kind: "exprStmt", expr: dispatch, loc }, { kind: "return", value: null, loc }],
        else_: null,
        loc,
      });
    }
    L.liftedFns.push({
      name: fname,
      params: [
        { localId: "ev.0", name: "ev", type: STRING },
        { localId: "args.0", name: "args", type: argsT },
      ],
      returnType: VOID,
      captures: [{ localId: "self.0", name: "self", type: selfT }],
      locals: [
        { id: "self.0", name: "self", type: selfT, mutable: false, boxed: true },
        { id: "ev.0", name: "ev", type: STRING, mutable: false },
        { id: "args.0", name: "args", type: argsT, mutable: false },
      ],
      body,
      loc,
    });
  }
  // The receiver lives in a fresh BOXED local so the capture can retain it
  // — the boundMethodValue mould, for the same reason.
  const recv = L.lowerExpr(methodAccess.expression);
  if (recv.type.kind !== "object") return why(`the lowered receiver is '${L.fmt(recv.type)}'`);
  const ctx = L.ctx;
  const count = ctx.localCounters.get("%bmrecv") ?? 0;
  ctx.localCounters.set("%bmrecv", count + 1);
  const recvId = `%bmrecv.${count}`;
  ctx.locals.push({ id: recvId, name: "%bmrecv", type: recv.type, mutable: false, boxed: true });
  if (process.env["SCRIPTC_BEMIT_WHY"] !== undefined) {
    console.error(`[bemit] BUILT ${fname} for ${recvIr.className}: ${arms.map((a) => a.name).join(",")}`);
  }
  return {
    kind: "seqExpr",
    stmts: [{ kind: "varDecl", localId: recvId, init: recv, loc }],
    result: { kind: "closure", fnName: fname, captures: [recvId], type: slot, loc },
    type: slot,
    loc,
  };
}


/* ══ THE BOUND-SUBSCRIBE DISPATCHER ══════════════════════════════════════
 *
 * `on: client.on.bind(client)` inside a plugin-context literal — the other
 * half of the coordinator idiom `boundEmitDispatcher` already answers, and
 * the shape zapo's `installWaClientPlugins` writes three lines running
 * (`on`, `off`, `once`) directly under the `emit` line that dispatcher
 * built.
 *
 * The member read alone has no value for exactly the reason emit's does
 * not: `on` monomorphizes per literal event name, so no single function
 * exists to take the address of. What exists is a function that names the
 * events itself — one `strEq` arm per event the SLOT's own constraint
 * admits, each arm registering with a STATIC name so the event keeps its
 * own tuple.
 *
 * WHAT IS DIFFERENT FROM EMIT, AND WHY EACH DIFFERENCE IS A HAZARD.
 *
 * (1) THE LISTENER COMES OUT OF AN IR UNION, not a `ts.Expression`. The
 *     direct path types the callback from its syntax node
 *     (`lowerListenerArg`); here the slot's second parameter is the erased
 *     `EvMap[K]`, which maps to the UNION of every event's declared handler
 *     type. The arm must extract its own handler out of that union, and the
 *     extraction is CHECKED (`checkedArmHelper`, the same machinery the
 *     emit dispatcher's payload extraction uses) — because the pair
 *     (name, listener) is bound by tsc's generic instantiation and by
 *     nothing the runtime performed. An `any`-typed forwarder that pairs
 *     'alpha' with 'beta''s listener would otherwise call a closure through
 *     the wrong signature with no diagnostic. A wrong pair now throws the
 *     catchable TypeError.
 *
 * (2) THE SLOT RETURNS `this`. Node's `on` is chainable, and the erased
 *     slot's return type is the receiver's class, not void. The arm hands
 *     back the captured receiver (upcast when the slot names an ancestor);
 *     a slot returning anything else declines.
 *
 * (3) `off` MUST FIND WHAT `on` REGISTERED. It does, and for a structural
 *     reason rather than a lucky one: both arms narrow the SAME closure
 *     value out of the union (a union payload is the closure pointer, not
 *     a copy), and the runtime's off matches listeners by identity — the
 *     same identity `emitter.off` and `listenerCount(name, fn)` already
 *     use for a directly registered listener.
 *
 * (4) AN EVENT WITH NO TABLE ENTRY IS ARMED, NOT SKIPPED. The emit
 *     dispatcher skips such a key because emitting a name nothing listens
 *     to is a no-op. The mirror of that argument is NOT available here:
 *     skipping would leave a listener unregistered, which `listenerCount`
 *     and `rawListeners` can both see, and Node would have registered it.
 *     So the arm is built from the key map's own declared handler, whose
 *     parameter list IS the event's tuple when no other site named it.
 *     That is sound because no emit can reach such a name: every emit's
 *     event name must be a compile-time string literal (`eventNameOf`), a
 *     literal-named emit on an emitter-rooted receiver always enters the
 *     program-global table, and a slot-routed emit — bound or loose — arms
 *     only names the table already holds. A name absent from the table can
 *     therefore be listened for and never fired, which is exactly what the
 *     registration does. */

/** The subscribe surface, with the (registering, once, prepend) triple each
 * spelling carries. */
const SUBSCRIBE_MEMBERS: ReadonlyMap<string, { registering: boolean; once: boolean; prepend: boolean }> = new Map([
  ["on", { registering: true, once: false, prepend: false }],
  ["addListener", { registering: true, once: false, prepend: false }],
  ["once", { registering: true, once: true, prepend: false }],
  ["prependListener", { registering: true, once: false, prepend: true }],
  ["prependOnceListener", { registering: true, once: true, prepend: true }],
  ["off", { registering: false, once: false, prepend: false }],
  ["removeListener", { registering: false, once: false, prepend: false }],
]);

/** The key map's declared handler for one event, as an IR function type —
 * read SYNTACTICALLY through the same alias walk `keyMapArity` uses, so a
 * wide event map costs one `getTypeFromTypeNode` per key and never a
 * signature query. Null for any spelling that is not a plain function type
 * with fixed parameters. */
function keyMapHandler(L: Lowerer, map: ts.Type, key: string): (IrType & { kind: "func" }) | null {
  const prop = L.checker.getPropertyOfType(map, key);
  if (prop === undefined) return null;
  const decl = L.checker.valueDeclarationOf(prop);
  if (decl === undefined || !ts.isPropertySignature(decl)) return null;
  const fn = handlerFnTypeNodeOf(decl.type, L.checker);
  if (fn === null || fn.parameters.some((p) => p.dotDotDotToken !== undefined)) return null;
  try {
    const mapped = L.mapTypeOf(L.checker.getTypeFromTypeNode(fn));
    if (mapped?.kind !== "func" || mapped.rest === true) return null;
    return mapped;
  } catch {
    return null;
  }
}

/* ── THE SLOT TUPLE, AND WHY BOTH DISPATCHERS MUST COMPUTE IT THE SAME WAY ──
 *
 * An event's program-global tuple is unified from the `.emit(` and `.on(`
 * sites the SYNTACTIC scan can see, and a call routed through a key-map slot
 * is not one of them: `runtime.emitEvent('auth_paired', { credentials })` is
 * a call on a function-typed FIELD, and `ctx.on('auth_paired', h)` is a call
 * on a record. So for an event whose only traffic goes through slots, the
 * table's tuple is a LOWER BOUND — the longest DIRECT listener — and not the
 * truth.
 *
 * The emit dispatcher already met that: zapo's consumer writes
 * `client.on('auth_paired', () => …)`, a listener that ignores its payload,
 * and the event's tuple sat at ZERO while the key map declares one. It read
 * the table as the truth and TRUNCATED — the arm emits zero arguments — and
 * that was exact as long as the table really was the maximum over every
 * listener.
 *
 * The subscribe dispatcher makes it false. Its arm registers the key map's
 * DECLARED handler, which for `auth_paired` reads one parameter, and the
 * runtime picks each entry's invoke shim by the listener's own arity and
 * hands it the tuple through a `va_list`. A one-parameter shim over a
 * zero-argument emit reads a slot nothing supplied: a wrong memory read with
 * no diagnostic, which is why the arm loop REFUSED — and one refused key
 * fences the whole dispatcher, so `installWaClientPlugins` stayed on the
 * member-as-a-VALUE fence over an event no plugin even listens to.
 *
 * Neither half is wrong on its own; they disagree about what an emit
 * supplies. The fix is to give them ONE answer: when no emit anywhere in the
 * program pinned the arity, the event's tuple is the key map's own
 * declaration, extended past whatever prefix the direct listeners reached.
 * The emit dispatcher then supplies it and the subscribe dispatcher may
 * register against it.
 *
 * TWO PROPERTIES MAKE THAT SAFE.
 *
 * (1) IT NEVER OVERRIDES AN OBSERVED EMIT. `fromEmit` means the scan saw a
 *     real `.emit(` with a literal name, and that site's argument count is
 *     the truth for it; the tuple stays exactly what unification produced,
 *     and a key map declaring more than it still refuses.
 *
 * (2) BOTH SIDES READ THE SAME DECLARATION. The extension comes from the
 *     RECEIVER CLASS's own event map — the one its typed `emit` overload
 *     names — never from the slot's, so it is a function of (class, event)
 *     alone. Two slots over one class, spelled over different key maps,
 *     cannot end up disagreeing about how many arguments an emit supplies:
 *     a slot whose own map declares FEWER than the extension reaches meets
 *     the payload-array gate and refuses, which is a diagnostic rather than
 *     a wrong read.
 *
 * A direct listener is unaffected: its shim is built from its OWN arity, and
 * declaring a prefix of the tuple is what the emitter promises everywhere. */

/** The event map the receiver CLASS declares on its own typed `emit`
 * overload, walking the base chain — the single source both dispatchers
 * extend a short tuple from. Null when the class declares no key map. */
function declaredEventMap(L: Lowerer, info: ClassInfo): ts.Type | null {
  for (let c: ClassInfo | null = info; c; c = c.base) {
    for (const m of c.decl?.members ?? []) {
      if (!ts.isMethodDeclaration(m)) continue;
      if (m.name === undefined || !ts.isIdentifier(m.name) || m.name.text !== "emit") continue;
      let sig: ts.Signature | undefined;
      try {
        sig = L.checker.getSignatureFromDeclaration(m);
      } catch {
        sig = undefined;
      }
      if (sig === undefined) continue;
      const found = keySetOfSignature(L, sig);
      if (found !== null) return found.map;
    }
  }
  return null;
}

/** The tuple a key-map slot's arm speaks for `key`: the table's own when an
 * emit pinned it, and otherwise the class's declared handler extended past
 * the longest direct listener's prefix. `classMap` is `declaredEventMap`'s
 * answer for the receiver class; a null map, a key the map does not spell
 * plainly, and a declaration no longer than the recorded tuple all leave the
 * tuple exactly as the table has it. */
function slotTuple(L: Lowerer, sig: EventSig | undefined, key: string, classMap: ts.Type | null): IrType[] | null {
  // No table entry is not this rule's business: nothing in the program emits
  // or listens for the name, and each caller already has its own answer for
  // that case (the emit dispatchers skip the key; the subscribe dispatcher
  // arms it from the SLOT's map, which may spell a plugin event the class's
  // own map does not).
  if (sig === undefined) return null;
  if (sig.fromEmit) return sig.tuple;
  if (classMap === null) return sig.tuple;
  const declared = keyMapHandler(L, classMap, key);
  if (declared === null || declared.params.length <= sig.tuple.length) return sig.tuple;
  return [...sig.tuple, ...declared.params.slice(sig.tuple.length)];
}

/** True when `cls` is `want` or descends from it. */
function classReaches(L: Lowerer, cls: string, want: string): boolean {
  for (let c: ClassInfo | null = L.classes.get(cls) ?? null; c; c = c.base) {
    if (c.def.name === want) return true;
  }
  return false;
}

/** The note a wrong (name, listener) pair carries. */
const SUBSCRIBE_NOTE = "a listener was registered under an event whose declared handler it is not";

/** `X.on.bind(X)` / `X.off.bind(X)` / `X.once.bind(X)` against a generic
 * key-map slot: the dispatcher, or null when any part of the shape does not
 * hold (the caller then keeps the member-as-a-value diagnostic). */
export function boundSubscribeDispatcher(
  L: Lowerer,
  call: ts.CallExpression,
  methodAccess: ts.PropertyAccessExpression,
): IrExpr | null {
  const why = (r: string): null => {
    if (process.env["SCRIPTC_BSUB_WHY"] !== undefined) {
      const l = locOf(call);
      console.error(`[bsub] ${l.file}@${l.start} ${r}`);
    }
    return null;
  };
  const member = methodAccess.name.text;
  const mode = SUBSCRIBE_MEMBERS.get(member);
  if (mode === undefined) return null;
  let recvIr: IrType | null;
  try {
    recvIr = L.mapTypeOf(L.typeOf(methodAccess.expression));
  } catch {
    return why("the receiver's type does not resolve");
  }
  if (recvIr?.kind !== "object") return why(`the receiver maps to '${recvIr ? L.fmt(recvIr) : "nothing"}'`);
  const info = L.classes.get(recvIr.className);
  if (!info || !emitterRooted(L, info)) return why("the receiver is not emitter-rooted");
  // The same contextual-type walk the emit dispatcher performs, and for the
  // same reason: `X.on.bind(X) as unknown as Slot` erases the destination
  // the program actually named, so the OUTERMOST asserted type is taken.
  let ctxTs = L.checker.getContextualType(call);
  if (ctxTs === undefined || L.mapTypeOf(ctxTs)?.kind !== "func") {
    let outer: ts.Node = call;
    while (
      ts.isParenthesizedExpression(outer.parent) ||
      ts.isAsExpression(outer.parent) ||
      ts.isTypeAssertion(outer.parent)
    ) {
      outer = outer.parent;
    }
    if (outer !== call && ts.isExpression(outer)) {
      try {
        const asserted = L.typeOf(outer);
        if (L.mapTypeOf(asserted)?.kind === "func") ctxTs = asserted;
      } catch { /* keep the contextual type */ }
    }
  }
  // NO CONTEXTUAL TYPE AT ALL — `const f = c.on.bind(c)`, and then `f` is
  // called, or handed on. There is no destination naming the shape, so the
  // dispatcher has to read it off the bind expression itself.
  //
  // That is not a weaker answer than a contextual type; on this shape it is
  // the STRONGER one. `strict` implies `strictBindCallApply`, so `bind`
  // resolves through `CallableFunction.bind` and the result carries the
  // member's own signature with `this` fixed — the very declaration
  // `emitterClassKeySet` reads the key set from. And it is the type the rest
  // of the program computes for the binding, so the closure the dispatcher
  // builds and every later use of it agree by construction, where a
  // contextual type is only required to be a supertype of the value.
  //
  // A contextual type still WINS when there is one: `X.on.bind(X) as unknown
  // as Slot` names a destination the program chose deliberately, and the
  // assertion walk above exists to honour it.
  if (ctxTs === undefined || L.mapTypeOf(ctxTs)?.kind !== "func") {
    try {
      const self = L.typeOf(call);
      if (L.mapTypeOf(self)?.kind === "func") ctxTs = self;
    } catch { /* keep whatever the contextual walk found */ }
  }
  if (ctxTs === undefined) return why("the bind site has no contextual type and its own type does not resolve");
  const slot = L.mapTypeOf(ctxTs);
  if (slot?.kind !== "func") return why(`the slot maps to '${slot ? L.fmt(slot) : "nothing"}'`);
  if (process.env["SCRIPTC_BSUB_WHY"] !== undefined) console.error(`[bsub] SLOTKEY ${typeKey(slot)}`);
  if (slot.rest === true || slot.params.length !== 2) {
    return why(`the slot takes ${slot.params.length} parameters (rest=${String(slot.rest === true)})`);
  }
  const nameT = slot.params[0]!;
  if (nameT.kind !== "string") return why(`the slot's event parameter is '${L.fmt(nameT)}'`);
  const lisT = slot.params[1]!;
  if (lisT.kind !== "func" && lisT.kind !== "union") return why(`the slot's listener parameter is '${L.fmt(lisT)}'`);
  // Chainable: the slot returns `this`, which erases to the receiver's own
  // class or an ancestor of it. A void slot is the other honest spelling.
  const retT = slot.ret;
  if (retT.kind !== "void" && !(retT.kind === "object" && classReaches(L, recvIr.className, retT.className))) {
    return why(`the slot returns '${L.fmt(retT)}'`);
  }
  // The slot's own constraint is the precise answer (the emit dispatcher's
  // fact (1)), but the surface zapo publishes does not give it: `WaClient<T>`
  // spells `<K extends keyof (WaClientEventMap & TPluginEvents)>`, and a type
  // NODE resolves in the scope it was written in, so the constraint comes back
  // with `TPluginEvents` still abstract and enumerates nothing. The receiver's
  // own class declares the CLOSED map on its own `on`, which is the same
  // second road `looseEmitDispatcher` already takes for `emit`. Arming a name
  // the slot could not have passed is dead code, never a wrong dispatch.
  const keySet = boundEmitKeySet(L, ctxTs) ?? emitterClassKeySet(L, methodAccess, info, member);
  if (keySet === null) return why("neither the slot nor the receiver class names an enumerable keyof event map");
  const table = emitterEvents(L);
  const classMap = declaredEventMap(L, info);
  const loc = locOf(call);

  const getRecord = (id: string) => L.shapes.get(id);
  const getUnion = (id: string) => L.unions.get(id);
  const arms: { name: string; tuple: IrType[]; boxed: boolean; listener: (v: () => IrExpr) => IrExpr }[] = [];
  for (const key of keySet.keys) {
    // The meta events hand their listener the affected event's NAME and, in
    // Node, the listener function itself — a second argument with no unified
    // static type. The direct path fences on it; so does this one.
    if (META_EVENTS.has(key)) return why(`'${key}' is a meta event`);
    if (streamForcedTuple(L, info, key) !== null) return why(`'${key}' is a stream event`);
    const sig = sigAt(table, evTableKey(info, key));
    if (sig?.conflict) return why(`'${key}' has conflicting argument types`);
    // A dyn-flavored listener elsewhere in the program means the bucket may
    // hold originals of mixed signatures; the arm has no one static tuple.
    if (sig?.dynListener) return why(`'${key}' has a dyn-flavored listener`);
    const want = keyMapHandler(L, keySet.map, key);
    if (want === null) return why(`the key map does not spell '${key}' plainly`);
    // The tuple this event carries — `slotTuple`'s rule, the same one the
    // emit dispatcher builds its payload from, so the arm registers a
    // listener of exactly the arity an emit through a slot supplies.
    const tuple = slotTuple(L, sig, key, classMap) ?? want.params;
    if (want.params.length > tuple.length) {
      return why(`the '${key}' handler declares ${want.params.length} parameters where the event's tuple has ${tuple.length}`);
    }
    // WHICH REGISTRATION THIS ARM NEEDS.
    //
    // The runtime stores an invoke shim per entry, chosen by the LISTENER's
    // own arity, and emit hands it the event's tuple through a va_list. So a
    // listener whose declared parameter is not the tuple's own type would
    // read the emitted slot AS something it is not — the one shape that must
    // never be registered, because it is a wrong memory read rather than a
    // diagnostic.
    //
    // Positions that agree register plainly. A position the table holds as
    // DYN and the key map declares statically is the shape corpus 7384 named
    // on the emit side: an event NOTHING in the program typed carries a dyn
    // tuple, because its bucket holds dyn adapters and its emits box. The
    // listener owed such an event is a BOXED one, so the arm registers
    // through the same `emitter.onDyn` path a directly written
    // checked-dynamic listener takes — the dyn box is the entry's IDENTITY
    // (so `off` still matches) and the dynCheck adapter is what emit invokes,
    // converting each boxed argument into the declared parameter at the call.
    //
    // Anything else fences the whole dispatcher, arm-by-arm gated rather than
    // best-effort: an arm dropped quietly is a listener Node registered and
    // this compiler did not.
    let boxed = false;
    for (let i = 0; i < want.params.length; i++) {
      if (typeEquals(want.params[i]!, tuple[i]!)) continue;
      if (tuple[i]!.kind !== "dyn") {
        return why(`the '${key}' handler's parameter ${i} is '${L.fmt(want.params[i]!)}' where the event's tuple has '${L.fmt(tuple[i]!)}'`);
      }
      boxed = true;
    }
    if (boxed) {
      // The same two gates `lowerDynListenerCall` applies to a directly
      // written checked-dynamic listener: every tuple position must box, and
      // the listener's own signature must cross the boundary.
      for (let i = 0; i < tuple.length; i++) {
        const t = tuple[i]!;
        if (t.kind !== "dyn" && !canConvertToDyn(t, getRecord, getUnion)) {
          return why(`'${key}' argument ${i} is '${L.fmt(t)}', which cannot box into a dynamic value`);
        }
      }
      if (!canBoxFuncIntoDyn(want, getRecord, getUnion)) {
        return why(`the '${key}' handler '${L.fmt(want)}' does not box across the dynamic boundary`);
      }
    }
    if (typeEquals(lisT, want)) {
      arms.push({ name: key, tuple, boxed, listener: (v) => v() });
      continue;
    }
    if (lisT.kind !== "union") return why(`the '${key}' handler is '${L.fmt(want)}' where the slot's listener parameter is '${L.fmt(lisT)}'`);
    const helper = L.checkedArmHelper(lisT.unionId, want, loc, SUBSCRIBE_NOTE);
    if (helper !== null) {
      arms.push({
        name: key,
        tuple,
        boxed,
        listener: (v) => ({ kind: "call", callee: helper, args: [v()], type: want, narrowBridge: true, loc }),
      });
      continue;
    }
    const tag = L.armTag(lisT.unionId, want);
    if (tag < 0) return why(`the '${key}' handler '${L.fmt(want)}' is not an arm of the slot's listener union`);
    arms.push({
      name: key,
      tuple,
      boxed,
      listener: (v) => ({ kind: "unionNarrow", unionId: lisT.unionId, tag, value: v(), type: want, loc }),
    });
  }
  if (arms.length === 0) return why("the slot's constraint names no event");

  // INTERNED per (receiver class, member, slot signature, ARMED NAMES).
  //
  // The first three are the obvious part: `on` and `once` wear the SAME slot
  // type and must not share a body. The fourth is the one that matters. Two
  // slots on one receiver can erase to the SAME IR function type and still
  // admit different event names -- `<K extends 'a' | 'b'>` and
  // `<K extends 'a' | 'b' | 'c'>` erase alike whenever the handlers coincide
  // -- and reusing a body armed for the smaller set would leave a listener
  // silently unregistered. That is a wrong VALUE with no diagnostic, which is
  // the one thing a dispatcher must never produce, so the armed set is part
  // of the identity rather than a consequence of it.
  const ikey = `emitsub:${recvIr.className}:${member}:${typeKey(slot)}:${arms.map((a) => `${a.boxed ? "d" : ""}${a.name}`).join(",")}`;
  let fname = L.widthHelpers.get(ikey);
  if (fname === undefined) {
    fname = `%emit.sub.${L.widthHelpers.size}`;
    L.widthHelpers.set(ikey, fname);
    const selfT: IrType = { kind: "object", className: recvIr.className };
    const self = (): IrExpr => ({ kind: "varRef", localId: "self.0", type: selfT, loc });
    const lisRef = (): IrExpr => ({ kind: "varRef", localId: "lis.0", type: lisT, loc });
    const chained = (): IrExpr | null => (retT.kind === "void" ? null : L.upcastTo(self(), retT.className));
    const body: IrStmt[] = [];
    for (const arm of arms) {
      const cb = arm.listener(lisRef);
      const reg: IrExpr = arm.boxed
        ? dynListenerRegistration(
          L, arm.tuple, self(), arm.name,
          { kind: "dynFrom", value: cb, type: DYN, loc },
          mode.registering, mode.once, mode.prepend, false, loc,
        )
        : {
          kind: "libCall",
          fn: mode.registering ? "emitter.on" : "emitter.off",
          args: mode.registering
            ? [self(), strLit(arm.name, loc), cb, boolLit(mode.once, loc), boolLit(mode.prepend, loc)]
            : [self(), strLit(arm.name, loc), cb],
          type: selfT,
          loc,
        };
      body.push({
        kind: "if",
        cond: {
          kind: "strEq",
          negated: false,
          left: { kind: "varRef", localId: "ev.0", type: STRING, loc },
          right: strLit(arm.name, loc),
          type: BOOL,
          loc,
        },
        then: [{ kind: "exprStmt", expr: reg, loc }, { kind: "return", value: chained(), loc }],
        else_: null,
        loc,
      });
    }
    // A name no arm claims: the constraint admits none, so nothing compiled
    // can ever emit it and Node's own registration would never fire. The
    // chain value is still what the caller gets back.
    body.push({ kind: "return", value: chained(), loc });
    L.liftedFns.push({
      name: fname,
      params: [
        { localId: "ev.0", name: "ev", type: STRING },
        { localId: "lis.0", name: "lis", type: lisT },
      ],
      returnType: retT,
      captures: [{ localId: "self.0", name: "self", type: selfT }],
      locals: [
        { id: "self.0", name: "self", type: selfT, mutable: false, boxed: true },
        { id: "ev.0", name: "ev", type: STRING, mutable: false },
        { id: "lis.0", name: "lis", type: lisT, mutable: false },
      ],
      body,
      loc,
    });
  }
  const recv = L.lowerExpr(methodAccess.expression);
  if (recv.type.kind !== "object") return why(`the lowered receiver is '${L.fmt(recv.type)}'`);
  const ctx = L.ctx;
  const count = ctx.localCounters.get("%bmrecv") ?? 0;
  ctx.localCounters.set("%bmrecv", count + 1);
  const recvId = `%bmrecv.${count}`;
  ctx.locals.push({ id: recvId, name: "%bmrecv", type: recv.type, mutable: false, boxed: true });
  if (process.env["SCRIPTC_BSUB_WHY"] !== undefined) {
    console.error(`[bsub] BUILT ${fname} for ${recvIr.className}.${member}: ${arms.map((a) => a.name).join(",")}`);
  }
  return {
    kind: "seqExpr",
    stmts: [{ kind: "varDecl", localId: recvId, init: recv, loc }],
    result: { kind: "closure", fnName: fname, captures: [recvId], type: slot, loc },
    type: slot,
    loc,
  };
}
