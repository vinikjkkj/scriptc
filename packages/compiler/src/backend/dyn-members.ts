/* WHICH members a boxed class instance answers for — computed ONCE, for
 * both backends.
 *
 * A class instance boxes into the checked-dynamic tree by reference, and
 * until the member table the box carried no way to reach a member at all:
 * `x.get()` through an untyped parameter answered Node's "x.get is not a
 * function" for a method the object plainly has, and `x.v` answered the
 * loud property-read fence. The methods were never dropped anywhere — a
 * class's methods are static functions in the emitted TU, and nothing the
 * descriptor carried could name one.
 *
 * The RENDERING of the table differs per lane (C emits wrapper functions
 * and a static array; LLVM emits the same two in .ll), but WHICH rows
 * exist must not: a name one lane answers and the other refuses is the
 * two-lanes-one-question defect this whole emission layer is arranged to
 * avoid. So the filters live here, in one place, and each emitter renders
 * what this returns.
 *
 * Every filter below is a SKIP that leaves the name exactly the answer it
 * has today — the fence, or the call ladder's tail — rather than a new
 * one. That is what makes the table strictly additive: it can turn a
 * wrong answer into a right one, and it can turn no right answer into
 * anything else.
 */
import {
  CLASS_PROPS_FIELD,
  DYN,
  type OrdPlan,
  parseOwnShadowField,
  canConvertToDyn,
  canDynCheckTo,
  EMITTER_CELL_NAMES,
  EMITTER_MIXIN_FIELD_NAME,
  GRAFTED_EMITTER_CELL_CLASSES,
  RUNTIME_EMITTER_CLASS,
  RUNTIME_ERROR_CLASSES,
  accessorIgnoresThis,
  RUNTIME_STREAM_CLASSES,
  typeEquals,
  type IrClassDef,
  type IrFunction,
  type IrRecordShape,
  type IrType,
  type IrUnionDef,
} from "../ir/nodes.js";

/** What both emitters' per-class graph nodes have in common. CEmitter's
 * ClassMeta and the LLVM lane's LlClassMeta both satisfy it; taking the
 * structural shape rather than either concrete type is what lets this
 * module be the single answer without either backend importing the
 * other. */
/** The module's inferred-field order plan (ir/nodes.ts orderRecordPlanOf),
 * registered by each backend before it emits a module: the member rows read it
 * for their ordinals (ordk). Null outside a module emission. */
let ORDER_PLAN: OrdPlan | null = null;
/** The program can ask util.inspect for showHidden/getters at run time (moduleUsesInspColors): accessor rows then carry the "ignores its receiver" bit
 * (accl bit 5), which the renderer needs to run a prototype accessor against no instance. Every other program emits its rows exactly as before. */
let INSP_EXT = false;
export function setDynInspExt(on: boolean): void {
  INSP_EXT = on;
}

export function setDynOrderPlan(plan: OrdPlan | null): void {
  ORDER_PLAN = plan;
}
export function getDynOrderPlan(): OrdPlan | null {
  return ORDER_PLAN;
}

export interface DynMemberClass {
  readonly def: IrClassDef;
  readonly base: DynMemberClass | null;
}

export type DynMemberRow =
  /** A declared FIELD: the emitter reads the struct slot and boxes it
   * through the toDyn walker the type already has. Enumerable — this is
   * what Object.keys and JSON.stringify report. */
  | { kind: "field"; name: string; type: IrType; absentWhenUndefined: boolean; ordk: number; hidden?: true; data?: IrFunction; nullIsAbsent?: true }
  /** A GETTER (`get:prop`): the emitter calls `fn` with the instance and
   * boxes the result. NOT enumerable, matching JS. */
  | { kind: "accessor"; name: string; fn: IrFunction; isStatic?: true; enumerable?: true; accl?: number }
  /** A METHOD: the emitter checks the dyn arguments into `fn`'s declared
   * parameter types and calls it with the instance as the receiver. NOT
   * enumerable — a class method is non-enumerable in JS, which is why
   * `Object.keys(new Box(7))` is ["v"] and not ["v","get"]. */
  | { kind: "method"; name: string; fn: IrFunction; isStatic?: true; accl?: number }
  /** An OWN property that shadows the method `name` with the method `target`
   * of the same class (ir/nodes.ts OwnShadow): enumerable and present while the
   * private boolean `flag` is set, its value the function `target`. The row
   * sits where the property was created among the own keys, which is BEFORE
   * the method rows, so a read by name must never find it: the runtime skips
   * these rows (enumerable 3) when it looks a member up and answers the
   * method, whose body forwards to `target` while the flag is set. */
  | { kind: "shadow"; name: string; target: string; flag: string; flagType: IrType; ordk: number }
  /** A SETTER with no getter beside it: a read answers undefined (JS), and util.inspect's showHidden lists it as `[Setter]`. NOT enumerable. */
  | { kind: "setOnly"; name: string; accl: number }
  /** One of the three own keys `EventEmitter.call(this)` creates on a grafted instance (_events, _eventsCount,
   * _maxListeners): enumerable, the value the emitter registry's (the runtime answers it, never a struct slot), born
   * where the instance's order record notes the key (ordk), absent before. `cell` indexes EMITTER_CELL_NAMES. */
  | { kind: "eeCell"; name: string; cell: number; ordk: number };

/**
 * The member table rows for one class, FLATTENED over its base chain with
 * own members first and overrides winning.
 *
 * Flattened, and not walked at run time, for two reasons that are really
 * one: the lookup becomes a single linear scan, and the row names the
 * implementation THIS class has — which is what makes a virtual method
 * come out right with no vtable involved. The table is per concrete
 * class, and the runtime resolves the instance's own class (from its
 * run-time preorder position, the fact `instanceof` reads) before reading
 * one.
 *
 * Returns [] when nothing survives the filters; a class with no members
 * needs no table, and an empty C array is not a C array.
 */
export function dynMemberRows(
  cls: DynMemberClass,
  fnByName: ReadonlyMap<string, IrFunction>,
  getRecord: (id: string) => IrRecordShape | undefined,
  getUnion: (id: string) => IrUnionDef | undefined,
): DynMemberRow[] {
  return dynMemberTable(cls, fnByName, getRecord, getUnion).rows;
}

/** The rows, plus whether the table is the class's WHOLE member set.
 *
 * `opaque` is true when some member the class has is NOT a row: a field or
 * method this table skipped (no dyn form for its type, an async or
 * generator body, a pruned implementation), or a chain that roots in a
 * runtime builtin whose members the table does not carry. It rides the
 * descriptor, and it is what lets a keyed read that misses the table answer
 * `undefined` (Node's answer for an absent property) exactly when no
 * skipped member could be the one asked for: `opaque` classes keep the loud
 * ladder instead. One computation for both lanes, like the rows. */
/** True when the class's chain reaches the runtime EventEmitter or a runtime stream class: the
 * descriptor declares the class not enumerable (the flag a class with a run-time property
 * table carries), so Object.keys, both JSON writers, util.inspect and Object.assign keep
 * the loud or empty answer they had. */
export function dynEnumerationFenced(cls: DynMemberClass): boolean {
  for (let c: DynMemberClass | null = cls; c !== null; c = c.base) {
    if (RUNTIME_STREAM_CLASSES.has(c.def.name) || c.def.name === RUNTIME_EMITTER_CLASS) return true;
  }
  // A grafted class's own keys (_events, _eventsCount, _maxListeners) are the emitter's state too.
  // ... except when its constructor runs EventEmitter.call(this) at a place the order record notes (the member table
  // then lists the three keys as eeCell rows, exact in every enumerating surface).
  return cls.def.fields.some((f) => f.name === EMITTER_MIXIN_FIELD_NAME) && !GRAFTED_EMITTER_CELL_CLASSES.has(cls.def.name);
}

/** 1 when the chain reaches the runtime EventEmitter and no runtime stream class, 2 when it
 * reaches a runtime stream class (their own-key prefix is far larger than the emitter's three
 * keys) or is a class grafted with the emitter API (its key order is not the class's to state), else 0. */
/** Does this class's chain root in a runtime Error class (`class DB extends
 * Error`)? Its instances carry the Error hierarchy's vtable prefix, and a
 * caught or rejected one must cross as the instance itself: the error
 * encoding would answer Error.prototype for it (the registry interns the
 * descriptor of every such class so the runtime finds it by position). */
export function isErrorRootedClass(cls: DynMemberClass): boolean {
  for (let c: DynMemberClass | null = cls; c !== null; c = c.base) if (RUNTIME_ERROR_CLASSES.has(c.def.name)) return true;
  return false;
}

/** Where an instance of this class keeps its EventEmitter state: "prefix" when the chain roots in
 * the runtime EventEmitter (or a runtime stream class, which embeds it: the instance IS the
 * ScrEmitter), `{ field }` for a class grafted by applyMixin(Y, EventEmitter) (a hidden slot
 * holding the emitter), null for a class that is no emitter. Feeds ScrDynClass.ee_off on both
 * lanes, so a boxed emitter instance answers the EventEmitter API through the dyn view. */
export function dynEmitterSlot(cls: DynMemberClass): "prefix" | { field: string } | null {
  for (let c: DynMemberClass | null = cls; c !== null; c = c.base) {
    if (RUNTIME_ERROR_CLASSES.has(c.def.name)) return null;
    if (c.def.name === RUNTIME_EMITTER_CLASS || RUNTIME_STREAM_CLASSES.has(c.def.name)) return "prefix";
  }
  if (cls.def.fields.some((f) => f.name === EMITTER_MIXIN_FIELD_NAME)) return { field: EMITTER_MIXIN_FIELD_NAME };
  return null;
}

export function dynRuntimeRoot(cls: DynMemberClass): number {
  let emitter = false;
  let props = false;
  // An Error-rooted instance has its own walk (errorRooted), whatever its property table holds.
  for (let c: DynMemberClass | null = cls; c !== null; c = c.base) if (RUNTIME_ERROR_CLASSES.has(c.def.name)) return 0;
  for (let c: DynMemberClass | null = cls; c !== null; c = c.base) {
    // A stream root keeps the fence: its own-key prefix is far larger than the emitter's.
    if (RUNTIME_STREAM_CLASSES.has(c.def.name)) return 2;
    if (c.def.fields.some((f) => f.name === CLASS_PROPS_FIELD)) props = true;
    if (c.def.name === RUNTIME_EMITTER_CLASS) emitter = true;
  }
  // A class grafted by applyMixin(Y, EventEmitter) carries the emitter's own keys (_events, _eventsCount,
  // _maxListeners) among its fields, in whatever place its constructor first runs EventEmitter.call(this):
  // the key ORDER is not a fact of the class, so every enumerating surface keeps its loud fence (2).
  // 5: a grafted class whose emitter keys are eeCell rows (GRAFTED_EMITTER_CELL_CLASSES), no run-time property table;
  // 6: the same WITH one (its keys list through the table walk, values and entries keep the fence).
  if (!emitter && cls.def.fields.some((f) => f.name === EMITTER_MIXIN_FIELD_NAME)) {
    if (GRAFTED_EMITTER_CELL_CLASSES.has(cls.def.name)) {
      // 7: the class applyMixin grafted onto itself (its own `constructor` is EventEmitter's: util.inspect names the
      // nearest ancestor instead); 5: a subclass of it.
      const target = !(cls.base?.def.fields.some((f) => f.name === EMITTER_MIXIN_FIELD_NAME) ?? false);
      // 8: the class that applied the graft AND carries a table (6 is a subclass of one).
      return props ? (target ? 8 : 6) : target ? 7 : 5;
    }
    return 2;
  }
  // 3: EventEmitter-rooted WITH a run-time property table; 4: a plain class WITH one. The walk lists the
  // table's enumerable keys after the members (scr_dyn_class.c walk_error).
  if (props) return emitter ? 3 : 4;
  return emitter ? 1 : 0;
}

/** The nearest RUNTIME-PROVIDED class in this class's chain (Error and its kinds, EventEmitter, the stream classes), for util.inspect's showHidden over
 * a class value: `name` is the class's JavaScript name, `layer` the number of user classes between this one and it (the prototype layer it
 * occupies in Node's three-layer protoProps walk). Null for a class whose chain holds no runtime class. */
export function dynRuntimeBaseInfo(cls: DynMemberClass): { name: string; layer: number } | null {
  let layer = -1;
  for (let c: DynMemberClass | null = cls; c !== null; c = c.base) {
    const e = RUNTIME_ERROR_CLASSES.get(c.def.name);
    if (e !== undefined) return { name: e.lib, layer };
    const s = RUNTIME_STREAM_CLASSES.get(c.def.name);
    if (s !== undefined) return { name: s.lib, layer };
    if (c.def.name === RUNTIME_EMITTER_CLASS) return { name: "EventEmitter", layer };
    layer++;
  }
  return null;
}

export function dynMemberTable(
  cls: DynMemberClass,
  fnByName: ReadonlyMap<string, IrFunction>,
  getRecord: (id: string) => IrRecordShape | undefined,
  getUnion: (id: string) => IrUnionDef | undefined,
): { rows: DynMemberRow[]; opaque: boolean; errorRooted: boolean; opaqueOwn: boolean } {
  let opaque = false;
  let streamOpaque = false;
  let errorRooted = false;
  // The cells the runtime's ScrError base lays out ahead of a user Error
  // subclass's own fields (name, message, code, stack, the expando bag).
  const prefix = new Set<string>();
  // A class whose chain reaches a RUNTIME-PROVIDED base gets no table at
  // all, and this one is not a scruple -- it is a regression caught by a
  // probe, written down.
  //
  // A user Error subclass's layout PREFIX is ScrError's own cells, so
  // `def.fields` lists name/message/code beside the user's own fields and
  // nothing here can tell them apart. Node makes `name` and `message`
  // own NON-ENUMERABLE properties, so Object.keys(new MyErr()) is
  // ["code"] and JSON.stringify is {"code":"X"} -- measured on v25.9.0.
  // With a table the boxed instance answered
  // `name,message,code | {"name":"Error","message":"boom","code":"X"}`,
  // at exit 0. That took JSON.stringify from a LOUD fence to a SILENTLY
  // WRONG object, which is a regression in kind and the one direction
  // this feature is not allowed to move.
  //
  // The same reasoning covers the emitter and stream hierarchies, whose
  // prefixes are internal cells (_events, _eventsCount, _maxListeners)
  // that Node does list -- but with values this representation does not
  // hold, which is the same wrong answer with the sign flipped.
  //
  // The cost is stated rather than hidden: a method on an Error or
  // EventEmitter subclass is still lost across the crossing. That is the
  // PRE-EXISTING behaviour, unchanged, and a narrower gap than the one
  // this whole change closes.
  //
  // THE ERROR HIERARCHY IS THE ONE EXCEPTION, and only for the surfaces that
  // read or write ONE named member. Its prefix cells are not rows (the
  // runtime answers message/name/code/stack and the expando bag itself,
  // from the ScrError the box holds), so what the table carries is the
  // user's own fields and methods, and `errorRooted` tells every ENUMERATING
  // surface (Object.keys, JSON, inspect, assign) to keep its fence: which
  // names Node lists for an error (name only when assigned, never message
  // or stack) is not something the cells can say.
  for (let c: DynMemberClass | null = cls; c !== null; c = c.base) {
    if (RUNTIME_ERROR_CLASSES.has(c.def.name)) {
      errorRooted = true;
      for (const f of c.def.fields) prefix.add(f.name);
      continue;
    }
    // The EventEmitter and stream hierarchies keep a table of the program's own members (their
    // runtime prefix is not in `def.fields`), so a METHOD CALL or field read through an untyped
    // receiver finds its member (mysql2's PromiseConnection holds a Connection, which extends
    // EventEmitter, in an untyped field). The table is `opaque` (a miss keeps the loud ladder:
    // on/emit/... are the runtime's) and the descriptor is not enumerable (dynEnumerationFenced):
    // the prefix Node lists (_events, _eventsCount, _maxListeners) is not something rows can state.
    if (RUNTIME_STREAM_CLASSES.has(c.def.name)) {
      streamOpaque = true;
      continue;
    }
    // The emitter hierarchy is NOT opaque: the EventEmitter.prototype members are answered by the
    // dyn view (scr_dyn_ee_ops), the three state cells (_events, _eventsCount, _maxListeners) keep
    // their fence by name (scr_dyn_objinst_miss), and any other name an emitter instance does not
    // have reads `undefined`, as in Node.
    if (c.def.name === RUNTIME_EMITTER_CLASS) continue;
    if (c.def.runtime === true) return { rows: [], opaque: true, errorRooted: false, opaqueOwn: true };
  }
  const rows: DynMemberRow[] = [];
  const seen = new Set<string>();

  // FIELDS, in layout order. A subclass's layout opens with its base
  // chain's fields as an identical prefix (that is what makes an upcast a
  // reinterpret), so one GEP through the derived struct reaches a base
  // field and `def.fields` is already the whole list.
  const shadows = cls.def.fields.flatMap((f) => {
    const sh = parseOwnShadowField(f.name);
    return sh === null ? [] : [{ f, sh }];
  });
  const pushed = new Set<string>();
  const pushShadows = (after: string | null): void => {
    for (const { f, sh } of shadows) {
      if (pushed.has(f.name) || (after !== null && sh.after !== after) || seen.has(sh.method)) continue;
      pushed.add(f.name);
      // The row is the property's; the name is not marked seen, because the
      // method row of the same name must still be emitted after it.
      // The flag is written on the property's first write, so its inferred-field ordinal places
      // the own key where Node creates it, not at the head of the static rows.
      const shOrd = ORDER_PLAN?.ordinalOf(cls.def.name, f.name) ?? null;
      rows.push({ kind: "shadow", name: sh.method, target: sh.target, flag: f.name, flagType: f.type, ordk: shOrd === null ? 0 : shOrd + 1 });
    }
  };
  pushShadows("");
  // Node's creation order (IrClassDef.keyOrder) rules the rows; the layout
  // order answers for any field keyOrder does not name.
  const keyOrdered = ((): typeof cls.def.fields => {
    const ko = cls.def.keyOrder;
    if (ko === undefined) return cls.def.fields;
    const byName = new Map(cls.def.fields.map((f) => [f.name, f] as const));
    const first = ko.map((n) => byName.get(n)).filter((f): f is (typeof cls.def.fields)[number] => f !== undefined);
    const named = new Set(ko);
    return [...first, ...cls.def.fields.filter((f) => !named.has(f.name))];
  })();
  for (const f of keyOrdered) {
    // The internal '%'-prefixed slots (%props and its family): no program
    // can spell one, so answering for it would invent a key Node does not
    // have.
    // The run-time property table (%props) is the ONE '%' slot a row names, and only as a HIDDEN
    // row (enumerable 0): the runtime reads it through the member lookup to walk the table's keys
    // after the declared fields, which is exactly the table's own key order. Hidden, so no
    // enumerating surface lists it and no name lookup answers it (no program spells '%props').
    if (f.name === CLASS_PROPS_FIELD) {
      if (!seen.has(f.name)) {
        seen.add(f.name);
        rows.push({ kind: "field", name: f.name, type: DYN, absentWhenUndefined: false, ordk: 0, hidden: true });
      }
      continue;
    }
    if (f.name.startsWith("%")) continue;
    // The hidden slot of an applyMixin(Y, EventEmitter) class: the emitter's own state, no
    // property of the instance (the dyn view answers the EventEmitter API from it).
    if (f.name === EMITTER_MIXIN_FIELD_NAME) continue;
    // A #PRIVATE field is not an own property in JS: Object.keys(new C(1))
    // is ["v"], not ["v","#h"] -- measured on v25.9.0. The frontend keys
    // privates by their spelled name, which no public identifier can
    // collide with, so the test is on the sigil exactly as the '%' one is.
    if (f.name.startsWith("#")) continue;
    if (prefix.has(f.name)) continue;
    if (seen.has(f.name)) continue;
    // A field whose type has no dyn representation at all keeps the
    // fence. Fabricating `undefined` for it would be the silent wrong
    // answer the fence exists to refuse.
    if (!canConvertToDyn(f.type, getRecord, getUnion)) {
      opaque = true;
      continue;
    }
    seen.add(f.name);
    const ordinal = ORDER_PLAN?.ordinalOf(cls.def.name, f.name) ?? null;
    // Prototype data under this field's name (nearest class first, like the prototype chain): what an unset field reads.
    let data: IrFunction | undefined;
    for (let c: DynMemberClass | null = cls; c !== null && data === undefined; c = c.base) {
      const d = c.def.dynFieldData?.find((x) => x.name === f.name);
      if (d !== undefined) data = fnByName.get(d.fn);
    }
    let nonEnumerable = false;
    for (let c: DynMemberClass | null = cls; c !== null; c = c.base) if (c.def.hiddenFields?.includes(f.name) === true) nonEnumerable = true;
    // A symbol-keyed slot: a string-key walk (Object.keys, for-in, JSON) never lists a symbol key.
    if (f.name.startsWith("Symbol(")) nonEnumerable = true;
    rows.push({ kind: "field", name: f.name, type: f.type, absentWhenUndefined: cls.def.absentFields?.includes(f.name) === true && cls.def.absentInit?.includes(f.name) !== true, ordk: ordinal === null ? 0 : ordinal + 1, ...(data !== undefined ? { data } : {}), ...(nonEnumerable ? { hidden: true as const } : {}), ...(f.name === "code" && f.type.kind === "string" && cls.def.fields[2] === f ? { nullIsAbsent: true as const } : {}) });
    pushShadows(f.name);
  }
  // A grafted class's emitter keys: rows born where the order record notes them (see "eeCell").
  if (GRAFTED_EMITTER_CELL_CLASSES.has(cls.def.name)) {
    EMITTER_CELL_NAMES.forEach((name, cell) => {
      const ordinal = ORDER_PLAN?.ordinalOf(cls.def.name, name) ?? null;
      if (ordinal === null || seen.has(name)) return;
      seen.add(name);
      rows.push({ kind: "eeCell", name, cell, ordk: ordinal + 1 });
    });
  }
  // A property whose predecessor field has no dyn row still exists; it goes
  // after the last field row.
  pushShadows(null);

  /** The implementation of `m` for THIS class: the nearest declarer at or
   * above it carrying an emitted function. Null for an abstract slot, for
   * a body the dead-stripper pruned, and for a name no ancestor
   * declares. */
  const implOf = (m: string): IrFunction | null => {
    for (let c: DynMemberClass | null = cls; c !== null; c = c.base) {
      const implicit = c.def.dynMethods?.find((d) => d.name === m);
      // a method an own property may shadow (lower-ownshadow.ts) splits into a dispatcher and `%ns`: the row looks the name up
      // first (scr_dyn_objinst_member declines the row when the instance's table holds it), so it runs the body
      if (implicit !== undefined) return fnByName.get(`${implicit.fn}%ns`) ?? fnByName.get(implicit.fn) ?? null;
      if (!(c.def.methods?.includes(m) ?? false)) continue;
      if (c.def.abstractMethods?.includes(m) ?? false) return null;
      return fnByName.get(`%${c.def.name}.${m}%ns`) ?? fnByName.get(`%${c.def.name}.${m}`) ?? null;
    }
    return null;
  };

  const names: string[] = [];
  for (let c: DynMemberClass | null = cls; c !== null; c = c.base) {
    // A runtime-provided base's methods (Error.prototype.toString) are the
    // runtime's to answer, not rows.
    if (c.def.runtime !== true) {
      for (const m of c.def.methods ?? []) if (!names.includes(m)) names.push(m);
    }
    for (const d of c.def.dynMethods ?? []) if (!names.includes(d.name)) names.push(d.name);
  }

  for (const raw of names) {
    // The WRITE path is not this table's: `x.v = 1` through a box is its
    // own question with its own fence, and half-answering it here would
    // make a setter run for a read.
    if (raw.startsWith("set:")) {
      const sname = raw.slice(4);
      if (!seen.has(sname) && !names.includes(`get:${sname}`) && !raw.startsWith("set:#")) {
        let level = 0;
        for (let c: DynMemberClass | null = cls; c !== null; c = c.base, level++) {
          if ((c.def.methods?.includes(raw) ?? false) || (c.def.dynMethods?.some((d) => d.name === raw) ?? false)) break;
        }
        seen.add(sname);
        rows.push({ kind: "setOnly", name: sname, accl: 1 | 2 | 16 | (Math.min(level, 3) << 2) });
      }
      continue;
    }
    // A #private method is no property of the instance (its name is not a
    // string key any program can read), so it can neither be a row nor make
    // the table incomplete.
    if (raw.startsWith("#")) continue;
    const accessor = raw.startsWith("get:");
    const name = accessor ? raw.slice(4) : raw;
    // A field of the same name already answers (a class cannot declare
    // both, but a base field and a derived accessor can collide).
    if (seen.has(name)) continue;
    const fn = implOf(raw);
    if (fn === null) {
      opaque = true;
      continue;
    }
    // A generator method answers a ScrGen, which is not a dyn value. Skipped rather than mis-boxed: claiming otherwise
    // is exactly the silent wrong answer this table exists to remove. An async method answers a ScrPromise, which boxes
    // by reference (SCR_DYN_PROMISE) like any promise the converters cross, so it is a row.
    if (fn.generator !== undefined) {
      opaque = true;
      continue;
    }
    // No receiver parameter: not an instance method (a static rides its
    // own unit name and never reaches here, but the shape is checked
    // rather than assumed — the emitter GEPs through this).
    if (fn.params.length === 0 || fn.params[0]!.type.kind !== "object") {
      opaque = true;
      continue;
    }
    // Every parameter beyond the receiver must be reachable OUT of a dyn
    // argument, and the result must be boxable back INTO one.
    const rest = fn.params.slice(1);
    if (rest.some((p) => p.type.kind !== "dyn" && !canDynCheckTo(p.type, getRecord, getUnion))) {
      opaque = true;
      continue;
    }
    const ret = fn.returnType;
    if (ret.kind !== "void" && ret.kind !== "dyn" && !canConvertToDyn(ret, getRecord, getUnion)) {
      opaque = true;
      continue;
    }
    seen.add(name);
    let accl = 0;
    if (accessor) {
      // the chain level of the declaring class and whether a setter is declared beside the getter (util.inspect's showHidden prints the
      // prototype's accessors, three prototype levels up, as [Getter] / [Getter/Setter])
      let level = 0;
      for (let c: DynMemberClass | null = cls; c !== null; c = c.base, level++) {
        if ((c.def.methods?.includes(raw) ?? false) || (c.def.dynMethods?.some((d) => d.name === raw) ?? false)) break;
      }
      accl = 1 | (names.includes(`set:${name}`) ? 2 : 0) | (Math.min(level, 3) << 2) | (INSP_EXT && accessorIgnoresThis(fn) ? 32 : 0);
    }
    if (!accessor) {
      // a method: its chain level and declared parameter count (the receiver is not one), for showHidden's rendering of a class value
      let level = 0;
      for (let c: DynMemberClass | null = cls; c !== null; c = c.base, level++) {
        if ((c.def.methods?.includes(raw) ?? false) || (c.def.dynMethods?.some((d) => d.name === raw) ?? false)) break;
      }
      let dc: DynMemberClass | null = cls;
      for (let k = 0; k < level && dc !== null; k++) dc = dc.base;
      const jsLen = dc?.def.memberLengths?.[raw] ?? Math.max(fn.params.length - 1, 0);
      accl = (Math.min(level, 3) << 2) | (Math.min(jsLen, 254) + 1) << 8;
    }
    rows.push(accessor ? { kind: "accessor", name, fn, accl } : { kind: "method", name, fn, accl });
  }

  return { rows, opaque: opaque || streamOpaque, errorRooted, opaqueOwn: opaque };
}

/** The rows of the STATIC side of a class (the table behind its class value:
 * `x.constructor`, a class passed to untyped code), flattened over the base
 * chain, derived first, from IrClassDef.dynStatics. Every row is
 * receiver-free (`isStatic`): the emitters call the function with the dyn
 * arguments checked into its parameters and nothing else.
 *
 * `opaque` has the instance table's meaning: some member of the static side
 * was skipped (an async static, a signature with no dyn form, a pruned
 * body), so a miss cannot be called absent. */
export function dynStaticTable(
  cls: DynMemberClass,
  fnByName: ReadonlyMap<string, IrFunction>,
  getRecord: (id: string) => IrRecordShape | undefined,
  getUnion: (id: string) => IrUnionDef | undefined,
): { rows: DynMemberRow[]; opaque: boolean } {
  const rows: DynMemberRow[] = [];
  const seen = new Set<string>();
  let opaque = false;
  for (let c: DynMemberClass | null = cls; c !== null; c = c.base) {
    for (const entry of c.def.dynStatics ?? []) {
      // The synthesized members (%dynStaticSet, %dynNew) belong to ONE class:
      // inheriting a base's would write the base's statics and construct the
      // base for a derived class value.
      if (c !== cls && entry.name.startsWith("%")) continue;
      // `get:` a static getter (non-enumerable, like a class accessor),
      // `field:` a static field read (an own ENUMERABLE data property).
      if (entry.name.startsWith("set:")) {
        // The setter half of an accessor pair only marks the getter row (sSetter below); a setter with no getter is a row of its own.
        const sname = entry.name.slice(4);
        if ((c.def.dynStatics ?? []).some((e) => e.name === `get:${sname}`) || seen.has(sname)) continue;
        seen.add(sname);
        let sl = 0;
        for (let cc: DynMemberClass | null = cls; cc !== null && cc !== c; cc = cc.base) sl++;
        rows.push({ kind: "setOnly", name: sname, accl: 1 | 2 | 16 | (Math.min(sl, 3) << 2) });
        continue;
      }
      const isField = entry.name.startsWith("field:");
      const accessor = isField || entry.name.startsWith("get:");
      const name = accessor ? entry.name.slice(isField ? 6 : 4) : entry.name;
      // A name is ONE member: the chain's first spelling of it wins.
      if (seen.has(name)) continue;
      seen.add(name);
      const fn = fnByName.get(entry.fn);
      if (fn === undefined) {
        opaque = true;
        continue;
      }
      if (fn.async === true || fn.generator !== undefined) {
        opaque = true;
        continue;
      }
      if (fn.params.some((p) => p.type.kind !== "dyn" && !canDynCheckTo(p.type, getRecord, getUnion))) {
        opaque = true;
        continue;
      }
      const ret = fn.returnType;
      if (ret.kind !== "void" && ret.kind !== "dyn" && !canConvertToDyn(ret, getRecord, getUnion)) {
        opaque = true;
        continue;
      }
      if (accessor && ret.kind === "void") {
        opaque = true;
        continue;
      }
      let slevel = 0;
      for (let cc: DynMemberClass | null = cls; cc !== null && cc !== c; cc = cc.base) slevel++;
      slevel = Math.min(slevel, 3);
      const sSetter = !isField && accessor && (c.def.dynStatics ?? []).some((e) => e.name === `set:${name}`);
      rows.push(
        accessor
          // An INHERITED static field is the base class object's own property,
          // not this one's: it reads through, and no own-key surface lists it.
          ? { kind: "accessor", name, fn, isStatic: true, accl: isField ? slevel << 2 : 1 | (sSetter ? 2 : 0) | (slevel << 2), ...(isField && c === cls ? { enumerable: true as const } : {}) }
          : { kind: "method", name, fn, isStatic: true, accl: (slevel << 2) | (Math.min(entry.len ?? fn.params.length, 254) + 1) << 8 },
      );
    }
  }
  return { rows, opaque };
}

/** The DISPLAY NAME a `ScrDynClass` descriptor carries: the string every
 * "on a dynamic X" fence prints and, since util.inspect joined the member
 * table, the one that goes before the brace (`Box { v: 7 }`).
 *
 * `def.name` is the IR name, and an IR name is a COMPILER name. It is
 * program-qualified, and for a class EXPRESSION it is `%cx<character
 * offset>.<binding name>` — so
 *
 *     const Box = class { constructor(v) { this.v = v } get() {...} }
 *     function see(x) { return require("node:util").inspect(x) }
 *     console.log(see(new Box(7)))
 *
 * printed `cx44. { v: 7 }` at EXIT 0 where node v25.9.0 prints
 * `Box { v: 7 }` — the compiler's own internal name, on stdout, in the
 * most ordinary thing a program does with a value. A class the frontend
 * synthesizes from a JavaScript pre-class constructor is the same fact
 * with a different prefix (`%pc<offset>.<name>`), and there the string
 * was a function of where in the file the constructor happened to sit.
 *
 * `def.jsName` is the JS-VISIBLE name — `C.name`, the value the `.name`
 * property lowering already folds to, following NamedEvaluation — which
 * is what Node prints and what an error text about a program's own value
 * should say. Empty for a truly anonymous class expression and absent on
 * the runtime-provided defs, which is why this falls back rather than
 * trusting it: there the IR name is the only name there is.
 *
 * Here, and not in either emitter, for the reason the member rows are
 * here: a name one lane prints and the other spells differently is the
 * two-lanes-one-question defect, and both emitters call this. */
/** The classes whose CLASS VALUE a dyn function box may hold when it is checked into `classval:C`: C and every
 * descendant of it whose completed constructor ABI equals C's (the invariant every classval flow keeps, which
 * `newValue` completion rests on). Preorder-ascending, so the first entry is C itself. */
export function classvalCandidates(
  className: string,
  classMeta: ReadonlyMap<string, DynMemberClass & { pre: number; post: number }>,
  fnByName: ReadonlyMap<string, IrFunction>,
): string[] {
  const root = classMeta.get(className);
  if (root === undefined) return [];
  const supCtor = fnByName.get(`%${className}.constructor`);
  const out: string[] = [];
  const members = [...classMeta.entries()]
    .filter(([, m]) => m.pre >= root.pre && m.pre <= root.post)
    .sort((a, b) => a[1].pre - b[1].pre);
  for (const [name, m] of members) {
    if (m.def.runtime === true) continue;
    if (name !== className) {
      const ctor = fnByName.get(`%${name}.constructor`);
      if (ctor === undefined || supCtor === undefined) continue;
      const same =
        ctor.params.length === supCtor.params.length &&
        ctor.params.every((p, i) => i === 0 || typeEquals(p.type, supCtor.params[i]!.type));
      if (!same) continue;
    }
    out.push(name);
  }
  return out;
}

export function dynDescBase<M extends DynMemberClass>(classMeta: ReadonlyMap<string, M>, meta: M): DynMemberClass | null {
  // The static side of a per-evaluation class extends nothing itself: the
  // `[class X extends Y]` line prints the evaluated class's own base.
  if (meta.def.evalOf !== undefined) return classMeta.get(meta.def.evalOf)?.base ?? null;
  return meta.base;
}

export function dynClassDisplayName(def: IrClassDef): string {
  // The static side of a per-evaluation class names the class VALUE: its `.name` exactly (empty for an
  // anonymous class, which `[class (anonymous)]` and "Class constructor  cannot be invoked" then spell like Node).
  if (def.evalOf !== undefined) return def.jsName ?? "";
  const js = def.jsName ?? "";
  if (js !== "") return js;
  // A class EXPRESSION whose name the lowering resolved to the empty string is anonymous: its `.name` is "", never the compiler's `cx<offset>.` spelling.
  if (def.jsName === "" && /^(?:[^%]*)%cx[0-9]+\.$/.test(def.name)) return "";
  return def.name.startsWith("%") ? def.name.slice(1) : def.name;
}
