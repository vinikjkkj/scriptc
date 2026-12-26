/* WIDENING CASTS OF A CONSTANT TABLE, READ THROUGH. `const WIDE = TABLE as Readonly<Record<Name, Entry>>`, where TABLE is a constant record literal whose
 * members are records with narrower member types than Entry, lowers to TABLE -> dyn -> Record<Name, Entry>: a whole second copy of the table (and the
 * records built from it) alive for the life of the program, where Node has one object. When nothing can tell the two apart, WIDE is not built: each
 * `WIDE[name]` reads TABLE's member and widens that one record.
 *
 * The rule fires only when ALL of these hold, else the cast lowers as before:
 *  - WIDE and TABLE are module constants without a temporal dead zone, each assigned once; TABLE from a record literal whose members are record literals;
 *  - both are plain records (no index signature, tuple, accessor or required-absent slot), with the same member names; every member of WIDE is one record
 *    shape E; every member of TABLE is a record with exactly E's member names, each of E's member type or of an arm of E's member union (widening only);
 *  - WIDE is used only as the receiver of a member read (`WIDE[name]`, `WIDE.name`);
 *  - the value of each such read is used only for member reads (directly, or through constants that are only used that way): it is never compared, stored,
 *    passed, returned, written, enumerated or captured, so that it is a fresh record on each read cannot be observed.
 * A write to TABLE after the cast is seen through WIDE (one object, as in Node). SCRIPTC_WIDEALIAS=report prints one line per candidate, =off disables. */
import { shapeHasAccessorSlots, STRING, BOOL, UNDEFINED_T, typeEquals } from "./nodes.js";
import type { IrExpr, IrFunction, IrGlobal, IrRecordShape, IrStmt, IrType, IrUnionDef, SrcLoc } from "./nodes.js";

type Node = Record<string, unknown>;
interface Shapes {
  get(id: string): IrRecordShape | undefined;
}
interface Unions {
  get(id: string): IrUnionDef | undefined;
  intern(arms: IrType[]): string;
}

const isNode = (v: unknown): v is Node => typeof v === "object" && v !== null && !Array.isArray(v);

/** Every node under `root` with its chain of ancestors (nearest last). */
function walk(root: unknown, visit: (n: Node, up: Node[]) => void): void {
  const up: Node[] = [];
  const go = (v: unknown): void => {
    if (Array.isArray(v)) {
      for (const x of v) go(x);
      return;
    }
    if (!isNode(v)) return;
    visit(v, up);
    up.push(v);
    for (const k of Object.keys(v)) if (k !== "loc" && k !== "type") go(v[k]);
    up.pop();
  };
  go(root);
}

/** How often the string `id` occurs under `root`, outside source locations and types. */
function occurrences(root: unknown, id: string): number {
  let n = 0;
  const go = (v: unknown): void => {
    if (v === id) n++;
    else if (Array.isArray(v)) for (const x of v) go(x);
    else if (isNode(v)) for (const k of Object.keys(v)) if (k !== "loc" && k !== "type") go(v[k]);
  };
  go(root);
  return n;
}

/** Why the value of `node` (ancestors `up`) is used for more than member reads, or null when it is not. */
function escapes(fn: IrFunction, node: Node, up: readonly Node[], seenLocals: Set<string>): string | null {
  const parent = up[up.length - 1];
  if (parent === undefined) return "a use with no parent";
  const rest = up.slice(0, -1);
  switch (parent["kind"]) {
    case "recordGet":
      return parent["obj"] === node ? null : "a record read's other operand";
    case "unionIsTag":
    case "exprStmt":
      return null;
    case "unionNarrow":
      return escapes(fn, parent, rest, seenLocals);
    case "call":
      return String(parent["callee"]).startsWith("%union.narrow.") ? escapes(fn, parent, rest, seenLocals) : `an argument of ${String(parent["callee"])}`;
    case "ternary":
      return parent["cond"] === node ? "a condition" : escapes(fn, parent, rest, seenLocals);
    case "seqExpr":
      return parent["result"] === node ? escapes(fn, parent, rest, seenLocals) : "a sequence statement";
    case "varDecl": {
      const id = String(parent["localId"]);
      if (seenLocals.has(id)) return null;
      seenLocals.add(id);
      let refs = 0;
      let why: string | null = null;
      walk(fn.body, (n, above) => {
        if (n["kind"] !== "varRef" || n["localId"] !== id) return;
        refs++;
        why ??= escapes(fn, n, above, seenLocals);
      });
      if (why !== null) return why;
      // the declaration and the reads are the only places that may name the binding (an assignment or a capture names it otherwise)
      return occurrences(fn.body, id) === refs + 1 ? null : "a binding that is written or captured";
    }
    default:
      return String(parent["kind"]);
  }
}

interface Cand {
  wide: IrGlobal;
  table: IrGlobal;
  wideShape: IrRecordShape;
  tableShape: IrRecordShape;
  entry: IrRecordShape;
  /** the distinct member records of the table */
  members: IrRecordShape[];
}

const plain = (s: IrRecordShape): boolean => s.indexValue === undefined && s.tuple !== true && s.reqabsent !== true && !shapeHasAccessorSlots(s);

/** The shape conditions of the rule; a string says why not. */
function shapeCand(wide: IrGlobal, table: IrGlobal, shapes: Shapes, unions: Unions): Cand | string {
  if (wide.type.kind !== "record" || table.type.kind !== "record" || wide.type.shapeId === table.type.shapeId) return "not two record shapes";
  const w = shapes.get(wide.type.shapeId);
  const t = shapes.get(table.type.shapeId);
  if (!w || !t || !plain(w) || !plain(t) || w.fields.length === 0 || w.fields.length !== t.fields.length) return "table shapes";
  const first = w.fields[0]!.type;
  if (first.kind !== "record" || !w.fields.every((f) => typeEquals(f.type, first))) return "the cast type's members are not one record shape";
  const entry = shapes.get(first.shapeId);
  if (!entry || !plain(entry)) return "entry shape";
  const tableByName = new Map(t.fields.map((f) => [f.name, f.type]));
  const members = new Map<string, IrRecordShape>();
  for (const f of w.fields) {
    const mt = tableByName.get(f.name);
    if (mt === undefined || mt.kind !== "record") return "a member name or a member that is not a record";
    if (members.has(mt.shapeId)) continue;
    const m = shapes.get(mt.shapeId);
    if (!m || !plain(m) || m.fields.length !== entry.fields.length) return "a member shape";
    const by = new Map(m.fields.map((x) => [x.name, x.type]));
    for (const ef of entry.fields) {
      const from = by.get(ef.name);
      if (from === undefined) return `member ${ef.name} is missing`;
      if (typeEquals(from, ef.type)) continue;
      if (ef.type.kind !== "union" || !unions.get(ef.type.unionId)?.arms.some((a) => typeEquals(a, from))) return `member ${ef.name} does not widen`;
    }
    members.set(mt.shapeId, m);
  }
  if (members.size > 8) return "too many member shapes";
  return { wide, table, wideShape: w, tableShape: t, entry, members: [...members.values()] };
}

/** `%widen.<n>(k)`: the table's member named `k`, widened to the entry shape, or undefined. */
function helper(name: string, c: Cand, unions: Unions, loc: SrcLoc): { fn: IrFunction; resultT: IrType & { kind: "union" }; entryTag: number } {
  const rec = (s: IrRecordShape): IrType => ({ kind: "record", shapeId: s.id });
  const srcId = unions.intern([...c.members.map(rec), UNDEFINED_T]);
  const srcT: IrType = { kind: "union", unionId: srcId };
  const outId = unions.intern([rec(c.entry), UNDEFINED_T]);
  const outT: IrType & { kind: "union" } = { kind: "union", unionId: outId };
  const tagIn = (id: string, t: IrType): number => unions.get(id)!.arms.findIndex((a) => typeEquals(a, t));
  const entryTag = tagIn(outId, rec(c.entry));
  const ref = (localId: string, type: IrType): IrExpr => ({ kind: "varRef", localId, type, loc });
  const locals: IrFunction["locals"] = [
    { id: "k.0", name: "k", type: STRING, mutable: false },
    { id: "v.0", name: "v", type: srcT, mutable: false },
  ];
  const body: IrStmt[] = [
    {
      kind: "varDecl",
      localId: "v.0",
      init: { kind: "recordKeyGet", obj: { kind: "varRef", localId: c.table.id, type: c.table.type, loc }, shapeId: c.tableShape.id, key: ref("k.0", STRING), type: srcT, loc },
      loc,
    },
  ];
  c.members.forEach((m, i) => {
    const tag = tagIn(srcId, rec(m));
    const local = `m.${i}`;
    locals.push({ id: local, name: "m", type: rec(m), mutable: false });
    const by = new Map(m.fields.map((x) => [x.name, x.type]));
    const fields = c.entry.fields.map((ef) => {
      const from = by.get(ef.name)!;
      const read: IrExpr = { kind: "recordGet", obj: ref(local, rec(m)), shapeId: m.id, field: ef.name, type: from, loc };
      let value: IrExpr = read;
      if (!typeEquals(from, ef.type) && ef.type.kind === "union") {
        value = { kind: "unionWrap", unionId: ef.type.unionId, tag: tagIn(ef.type.unionId, from), value: read, type: ef.type, loc };
      }
      return { name: ef.name, value, own: true as const };
    });
    const built: IrExpr = { kind: "recordLit", fields, presence: true, type: rec(c.entry), loc };
    body.push({
      kind: "if",
      cond: { kind: "unionIsTag", unionId: srcId, tag, negated: false, value: ref("v.0", srcT), type: BOOL, loc },
      then: [
        { kind: "varDecl", localId: local, init: { kind: "unionNarrow", unionId: srcId, tag, value: ref("v.0", srcT), type: rec(m), loc }, loc },
        { kind: "return", value: { kind: "unionWrap", unionId: outId, tag: entryTag, value: built, type: outT, loc }, loc },
      ],
      else_: null,
      loc,
    });
  });
  body.push({
    kind: "return",
    value: { kind: "unionWrap", unionId: outId, tag: tagIn(outId, UNDEFINED_T), value: { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc }, type: outT, loc },
    loc,
  });
  return { fn: { name, params: [{ localId: "k.0", name: "k", type: STRING }], returnType: outT, locals, body, loc }, resultT: outT, entryTag };
}

export function aliasWidenedCasts(functions: IrFunction[], globals: readonly IrGlobal[], shapes: Shapes, unions: Unions): void {
  const mode = process.env["SCRIPTC_WIDEALIAS"];
  if (mode === "off") return;
  const byId = new Map(globals.filter((g) => !g.mutable && g.tdz !== true).map((g) => [g.id, g]));
  // the casts: `const WIDE = dynCheck(dynFrom(TABLE))` at the top level of a module's init
  const casts: { fn: IrFunction; stmt: IrStmt; wide: IrGlobal; table: IrGlobal; loc: SrcLoc }[] = [];
  for (const fn of functions) {
    if (!fn.name.startsWith("%init")) continue;
    for (const stmt of fn.body) {
      if (stmt.kind !== "assign" || stmt.value.kind !== "dynCheck" || stmt.value.value.kind !== "dynFrom") continue;
      const src = stmt.value.value.value;
      const wide = byId.get(stmt.localId);
      const table = src.kind === "varRef" ? byId.get(src.localId) : undefined;
      if (wide && table && wide.type.kind === "record" && table.type.kind === "record") casts.push({ fn, stmt, wide, table, loc: stmt.loc });
    }
  }
  if (casts.length === 0) return;
  // the one initializer of each constant involved
  const inits = new Map<string, IrExpr[]>();
  for (const fn of functions) {
    walk(fn.body, (n) => {
      if (n["kind"] !== "assign") return;
      const id = String(n["localId"]);
      if (!byId.has(id)) return;
      let list = inits.get(id);
      if (list === undefined) inits.set(id, (list = []));
      list.push(n["value"] as IrExpr);
    });
  }
  let seq = 0;
  for (const cast of casts) {
    const say = (verdict: string): void => {
      if (mode === "report") process.stderr.write(`[widealias] ${cast.wide.id} <- ${cast.table.id}: ${verdict}\n`);
    };
    const c = shapeCand(cast.wide, cast.table, shapes, unions);
    if (typeof c === "string") {
      say(`keep (${c})`);
      continue;
    }
    const tableInit = inits.get(cast.table.id);
    if (
      inits.get(cast.wide.id)?.length !== 1 ||
      tableInit?.length !== 1 ||
      tableInit[0]!.kind !== "recordLit" ||
      !tableInit[0]!.fields.every((f) => f.value.kind === "recordLit")
    ) {
      say("keep (the table is not one literal of literals)");
      continue;
    }
    // every use of WIDE: a member read whose value only feeds member reads
    const uses: Node[] = [];
    let why: string | null = null;
    let named = 0;
    for (const fn of functions) {
      named += occurrences(fn.body, cast.wide.id);
      walk(fn.body, (n, up) => {
        if (why !== null || n["kind"] !== "varRef" || n["localId"] !== cast.wide.id) return;
        const read = up[up.length - 1];
        if (read === undefined || read["obj"] !== n || (read["kind"] !== "recordKeyGet" && read["kind"] !== "recordGet")) {
          why = `WIDE used by ${String(read?.["kind"])}`;
          return;
        }
        if (read["kind"] === "recordKeyGet") {
          const rt = read["type"] as IrType;
          const arms = rt.kind === "union" ? unions.get(rt.unionId)?.arms : undefined;
          if (read["overflowOnly"] === true || arms?.length !== 2 || !arms.some((a) => a.kind === "undefinedT")) {
            why = "a keyed read of another type";
            return;
          }
        }
        why = escapes(fn, read, up.slice(0, -1), new Set());
        uses.push(read);
      });
      if (why !== null) break;
    }
    if (why === null && named !== uses.length + 1) why = "WIDE is named other than by its reads";
    if (why !== null) {
      say(`keep (${why})`);
      continue;
    }
    const name = `%widen.${seq++}`;
    const h = helper(name, c, unions, cast.loc);
    for (const read of uses) {
      const loc = read["loc"] as SrcLoc;
      const entryT = read["type"] as IrType;
      let replacement: Node;
      if (read["kind"] === "recordKeyGet") {
        replacement = { kind: "call", callee: name, args: [read["key"]], type: h.resultT, loc };
      } else {
        const key: IrExpr = { kind: "strLit", value: String(read["field"]), type: STRING, loc };
        replacement = { kind: "unionNarrow", unionId: h.resultT.unionId, tag: h.entryTag, value: { kind: "call", callee: name, args: [key], type: h.resultT, loc }, type: entryT, loc };
      }
      for (const k of Object.keys(read)) delete read[k];
      Object.assign(read, replacement);
    }
    cast.fn.body.splice(cast.fn.body.indexOf(cast.stmt), 1);
    functions.push(h.fn);
    say(`read through, ${c.wideShape.fields.length} members, ${c.members.length} member shapes, ${uses.length} reads`);
  }
}
