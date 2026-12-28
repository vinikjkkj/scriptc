/* LOOP COUNTER COPY: a closure made inside `for (let i ...)` that only reads `i` does not need `i` to live in a box.
 *
 * A captured `for (let i ...)` variable is boxed, renewed every iteration and read through the box by the loop itself. When nothing writes an
 * iteration's binding once a closure over it exists, a copy taken where the closure is made is indistinguishable from the shared cell:
 *
 *   for (let i = 0; i < n; i++) { if (c) { use(() => i) } }
 *   ->  for (let i = 0; i < n; i++) { if (c) { const i' = i; use(() => i') } }
 *
 * `i` is then a plain unboxed local (the later numeric passes may narrow it) and a box is made only on the paths that make a closure.
 *
 * WHAT QUALIFIES, all of it required:
 *  - `i` is the loop's own varDecl, boxed and not `tdz`;
 *  - no closure that names it is made in the loop head (init, condition, update), and at least one is made in the body;
 *  - every write of `i` in the body sits in a body statement BEFORE the first one that makes such a closure (the condition and the update write
 *    a binding no closure has seen yet);
 *  - no closure body, however deeply forwarded, writes it.
 *
 * ONE copy per iteration at most: it is declared in the deepest statement list that holds every creation site, reached through `if` arms and
 * blocks only (never into a nested loop), so two closures of one iteration share it as they shared the box and the program never allocates more
 * boxes than before.
 *
 * SCRIPTC_LOOPCOPY=off turns the pass off (the A/B arm). SCRIPTC_LOOPCOPY=force is the positive control: it skips the writer tests, which must
 * break the rows that cover a write after the closure is made. */

import type { IrFunction, IrModule, IrStmt } from "./nodes.js";

type Node = Record<string, unknown>;
type ClosureNode = { fnName: string; captures: string[] };

const WRITERS: ReadonlySet<string> = new Set(["assign", "assignExpr", "incDec", "forOf"]);

function visit(n: unknown, f: (rec: Node) => void): void {
  if (n === null || typeof n !== "object") return;
  if (Array.isArray(n)) {
    for (const el of n) visit(el, f);
    return;
  }
  const rec = n as Node;
  if (typeof rec["kind"] === "string") f(rec);
  for (const k in rec) {
    if (k === "loc" || k === "type") continue;
    visit(rec[k], f);
  }
}

function sitesIn(n: unknown, id: string): ClosureNode[] {
  const out: ClosureNode[] = [];
  visit(n, (rec) => {
    if (rec["kind"] !== "closure") return;
    const c = rec as unknown as ClosureNode;
    if (c.captures.includes(id)) out.push(c);
  });
  return out;
}

function writes(n: unknown, id: string): boolean {
  let found = false;
  visit(n, (rec) => {
    const kind = rec["kind"] as string;
    if (WRITERS.has(kind) && rec["localId"] === id) found = true;
    else if (kind === "tryCatch" && rec["catchLocalId"] === id) found = true;
  });
  return found;
}

/** True when some closure body reached from these creation sites writes its capture of the local. A lifted body names a capture by its OWN local
 * id, matched to the creation site by position, so the id is translated at every step. */
function writtenInside(sites: ClosureNode[], id: string, byName: Map<string, IrFunction>): boolean {
  const seen = new Set<string>();
  const queue: Array<[ClosureNode, string]> = sites.map((s) => [s, id]);
  for (let q = 0; q < queue.length; q++) {
    const [site, outer] = queue[q]!;
    const target = byName.get(site.fnName);
    if (target === undefined) return true;
    for (let k = 0; k < site.captures.length; k++) {
      if (site.captures[k] !== outer) continue;
      const inner = target.captures?.[k]?.localId;
      if (inner === undefined) return true;
      const key = `${site.fnName} ${inner}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (writes(target.body, inner)) return true;
      for (const nested of sitesIn(target.body, inner)) queue.push([nested, inner]);
    }
  }
  return false;
}

/** The statement list the copy is declared in, and the position in it. */
function insertionPoint(body: IrStmt[], id: string): { list: IrStmt[]; at: number } {
  let list = body;
  for (;;) {
    const holding: number[] = [];
    list.forEach((s, i) => {
      if (sitesIn(s, id).length > 0) holding.push(i);
    });
    const at = holding[0]!;
    if (holding.length !== 1) return { list, at };
    const s = list[at] as unknown as Node;
    if (s["kind"] === "block") {
      list = s["body"] as IrStmt[];
      continue;
    }
    if (s["kind"] === "if" && sitesIn(s["cond"], id).length === 0) {
      const arms = [s["then"], s["else"]].filter((a): a is IrStmt[] => Array.isArray(a) && sitesIn(a, id).length > 0);
      if (arms.length === 1) {
        list = arms[0]!;
        continue;
      }
    }
    return { list, at };
  }
}

/** Returns how many loop counters stopped being boxed. */
export function loopCaptureCopy(mod: IrModule): number {
  const mode = process.env["SCRIPTC_LOOPCOPY"] ?? "force";
  if (mode === "off") return 0;
  const force = mode === "force";
  let byName: Map<string, IrFunction> | null = null;
  let copied = 0;
  for (const fn of mod.functions) {
    const loops: Array<Extract<IrStmt, { kind: "for" }>> = [];
    visit(fn.body, (rec) => {
      if (rec["kind"] === "for") loops.push(rec as unknown as Extract<IrStmt, { kind: "for" }>);
    });
    for (const loop of loops) {
      if (loop.init === null || loop.init.kind !== "varDecl") continue;
      const id = loop.init.localId;
      const local = fn.locals.find((l) => l.id === id);
      if (local === undefined || local.boxed !== true || local.tdz === true) continue;
      if (sitesIn([loop.init, loop.cond, loop.update], id).length > 0) continue;
      const sites = sitesIn(loop.body, id);
      if (sites.length === 0) continue;
      const first = loop.body.findIndex((s) => sitesIn(s, id).length > 0);
      if (!force) {
        if (writes(loop.body.slice(first), id)) continue;
        byName ??= new Map(mod.functions.map((f) => [f.name, f]));
        if (writtenInside(sites, id, byName)) continue;
      }
      const { list, at } = insertionPoint(loop.body, id);
      const copyId = `${id}.lc${copied}`;
      fn.locals.push({ id: copyId, name: local.name, type: local.type, mutable: false, boxed: true });
      for (const s of sites) s.captures = s.captures.map((c) => (c === id ? copyId : c));
      list.splice(at, 0, { kind: "varDecl", localId: copyId, init: { kind: "varRef", localId: id, type: local.type, loc: loop.loc }, loc: loop.loc });
      delete local.boxed;
      copied++;
    }
  }
  return copied;
}
