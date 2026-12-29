/* The child reads of the tsgo AST client, flattened.
 *
 * Every `.name`, `.expression` or `.statements` of a client node is `getNamedChild(name)`: a kind read, a lookup of the kind's property list, an
 * `indexOf` in it, then `getChildAtOrder` through two more getters for the child mask, and `getOrCreateChildAtNodeIndex` through the virtual
 * `sourceFile` getter. The lowering asks about a billion times per large build, almost always for a child it has read before; `forEachChild`
 * pays the same getter chain per child. Both are pure functions of the immutable binary buffer, so they are replaced by one function each that
 * reads the DataView directly. Nothing is remembered per node: the only state is one small table per property name (kind -> child position),
 * filled by asking the ORIGINAL method with a stand-in receiver, so the client's own property table stays the single source of truth.
 *
 * The same rules as node-string-cache.ts: the class is found from a live node's prototype chain and patched once; the patch applies only when the
 * methods have the expected shape and a probe over real nodes answers identically to the originals; any failure restores the originals and leaves
 * the client as shipped, reported by nodeChildReadsStatus() (test/ts7/node-child-reads.test.ts fails if the real client stops being patched). */
import { SyntaxKind } from "./enums.js";

export type NodeChildReadsStatus = "unpatched" | "patched" | "absent";
let status: NodeChildReadsStatus = "unpatched";

export function nodeChildReadsStatus(): NodeChildReadsStatus {
  return status;
}

/* The client's binary node record (typescript/dist/api/node/protocol.js); the probe fails if any of these moves. */
const NODE_LEN = 28;
const KIND = 0;
const NEXT = 12;
const PARENT = 16;
const DATA = 20;
const LIST_KIND = 0xffffffff;
/** More than the number of SyntaxKinds; a kind beyond it takes the original method. */
const KINDS = 1024;
/** Table cells: 0 = not asked yet, ABSENT = the kind has no such property, else child position + FIRST. */
const ABSENT = 1;
const FIRST = 2;

const POPCOUNT = new Uint8Array(256);
for (let i = 1; i < 256; i++) POPCOUNT[i] = POPCOUNT[i >> 1]! + (i & 1);

interface RawFile {
  nodes: (RawNode | undefined)[];
  _offsetNodes: number;
}
interface RawNode {
  view: DataView;
  index: number;
  _byteIndex: number;
  _sourceFile: RawFile;
  getOrCreateChildAtNodeIndex(index: number): RawNode & { forEachNode(cb: unknown): unknown };
}

type NamedChild = (this: unknown, name: string) => unknown;
type ForEachChild = (this: RawNode, visitNode: (n: unknown) => unknown, visitList?: (n: unknown) => unknown) => unknown;

let shipped: { getNamedChild: NamedChild; forEachChild: ForEachChild } | undefined;

/** The client's own two methods, once they have been replaced (the test compares the replacements against them). */
export function shippedChildReads(): { getNamedChild: NamedChild; forEachChild: ForEachChild } | undefined {
  return shipped;
}

function patched(namedChild: NamedChild): { getNamedChild: NamedChild; forEachChild: ForEachChild } {
  const tables = new Map<string, Uint8Array>();
  const getNamedChild = function (this: RawNode, name: string): unknown {
    let table = tables.get(name);
    if (table === undefined) tables.set(name, (table = new Uint8Array(KINDS)));
    const view = this.view;
    const at = this._byteIndex;
    const kind = view.getUint32(at + KIND, true);
    let cell = table[kind];
    if (cell === undefined) return namedChild.call(this, name);
    if (cell === 0) {
      // the original decides which position `name` has in this kind: its getChildAtOrder is answered by the stand-in
      const order = namedChild.call({ kind, getChildAtOrder: (o: number) => o }, name) as number | undefined;
      cell = table[kind] = order === undefined ? ABSENT : order + FIRST;
    }
    if (cell === ABSENT) return undefined;
    const order = cell - FIRST;
    const data = view.getUint32(at + DATA, true);
    let skip = order;
    // only a node whose data type is "children" (top two bits clear) has a presence mask; the others hold every property
    if (data >>> 30 === 0) {
      const mask = data & 0xff;
      if ((mask & (1 << order)) === 0) return undefined;
      skip = POPCOUNT[mask & ((1 << order) - 1)]!;
    }
    const file = this._sourceFile;
    const base = file._offsetNodes;
    let child = this.index + 1;
    for (let i = 0; i < skip; i++) child = view.getUint32(base + child * NODE_LEN + NEXT, true);
    return file.nodes[child] ?? this.getOrCreateChildAtNodeIndex(child);
  };
  const forEach: ForEachChild = function (this: RawNode, visitNode, visitList) {
    const view = this.view;
    if (this._byteIndex >= view.byteLength - NODE_LEN) return undefined;
    const file = this._sourceFile;
    const base = file._offsetNodes;
    const index = this.index;
    if (view.getUint32(base + (index + 1) * NODE_LEN + PARENT, true) !== index) return undefined;
    const nodes = file.nodes;
    let next = index + 1;
    do {
      const at = base + next * NODE_LEN;
      const child = (nodes[next] as ReturnType<RawNode["getOrCreateChildAtNodeIndex"]> | undefined) ?? this.getOrCreateChildAtNodeIndex(next);
      const kind = view.getUint32(at + KIND, true);
      if (kind === LIST_KIND) {
        const result = visitList ? visitList(child) : child.forEachNode(visitNode);
        if (result) return result;
      } else if (kind !== SyntaxKind.JSDoc) {
        const result = visitNode(child);
        if (result) return result;
      }
      next = view.getUint32(at + NEXT, true);
    } while (next);
    return undefined;
  };
  return { getNamedChild: getNamedChild as NamedChild, forEachChild: forEach };
}

/** The property names the probe compares on the first nodes of the first file (the test compares every getter the client has). */
const PROBE_NAMES = ["name", "expression", "statements", "declarationList", "declarations", "initializer", "type", "body", "parameters", "left", "right", "arguments", "modifiers", "moduleSpecifier", "importClause", "endOfFileToken"];
const PROBE_NODES = 256;

function probe(root: RawNode, namedChild: NamedChild, forEachChild: ForEachChild, fast: { getNamedChild: NamedChild; forEachChild: ForEachChild }): boolean {
  const queue: RawNode[] = [root];
  for (let i = 0; i < queue.length && i < PROBE_NODES; i++) {
    const n = queue[i]!;
    for (const name of PROBE_NAMES) if (fast.getNamedChild.call(n, name) !== namedChild.call(n, name)) return false;
    const a: unknown[] = [];
    const b: unknown[] = [];
    forEachChild.call(n, (c) => void a.push(c));
    fast.forEachChild.call(n, (c) => void b.push(c));
    if (a.length !== b.length || a.some((c, j) => c !== b[j])) return false;
    queue.push(...(a as RawNode[]));
  }
  return true;
}

export function installNodeChildReads(anyNode: object): void {
  if (status !== "unpatched") return;
  let proto: object | null = Object.getPrototypeOf(anyNode) as object | null;
  while (proto !== null && !Object.hasOwn(proto, "getNamedChild")) proto = Object.getPrototypeOf(proto) as object | null;
  if (proto === null) {
    status = "absent";
    return;
  }
  const named = Object.getOwnPropertyDescriptor(proto, "getNamedChild");
  const each = Object.getOwnPropertyDescriptor(proto, "forEachChild");
  const namedChild = named?.value as NamedChild | undefined;
  const forEachChild = each?.value as ForEachChild | undefined;
  const root = anyNode as RawNode;
  if (
    named === undefined || each === undefined || typeof namedChild !== "function" || typeof forEachChild !== "function" ||
    namedChild.length !== 1 || forEachChild.length !== 2 || !named.configurable || !each.configurable ||
    !(root.view instanceof DataView) || typeof root._byteIndex !== "number" || typeof root._sourceFile?._offsetNodes !== "number" || !Array.isArray(root._sourceFile.nodes)
  ) {
    status = "absent";
    return;
  }
  const fast = patched(namedChild);
  let ok = false;
  try {
    ok = probe(root, namedChild, forEachChild, fast);
  } catch {
    ok = false;
  }
  if (!ok) {
    status = "absent";
    return;
  }
  shipped = { getNamedChild: namedChild, forEachChild };
  Object.defineProperty(proto, "getNamedChild", { ...named, value: fast.getNamedChild });
  Object.defineProperty(proto, "forEachChild", { ...each, value: fast.forEachChild });
  status = "patched";
}
