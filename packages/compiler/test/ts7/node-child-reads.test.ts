/* The flattened child reads over the tsgo AST client (src/frontend/ts7/node-child-reads.ts) must really apply to the installed client and must
 * answer exactly what the client's own methods answer, for every property getter the client has, on every node of a source with many shapes. The
 * originals are taken BEFORE the first program is made, so the comparison is against the shipped code. */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { installNodeChildReads, nodeChildReadsStatus, shippedChildReads } from "../../src/frontend/ts7/node-child-reads.js";
import { ad, options7 } from "./harness.js";

const host = new ad.Ts7Host();
afterAll(() => host.close());

const SOURCE = `import def, { a as b } from "./x.js";
export * as ns from "./y.js";
/** doc */
export default class C<T extends object = {}> extends Base<T> implements I {
  #p?: number = 1;
  static { this.x = 2; }
  constructor(private readonly q: string, ...rest: T[]) { super(q); }
  get g(): number { return this.#p!; }
  async *m?<U>(this: C<T>, { d = 3, ...e }: any): AsyncGenerator<U> { yield* await d; }
}
enum E { A = 1, B }
namespace N { export type M<K> = { readonly [P in keyof K]?: K[P] extends infer R ? R : never }; }
declare module "z" { interface Z { (x: number): void; new (): Z; [k: string]: unknown } }
label: for (let i = 0, j = 9; i < j; i++, j--) { if (i) continue label; else break label; }
for (const k in {}) for (const v of []) do while (false); while (true);
switch (1) { case 1: break; default: throw new Error(\`t \${1} u\`); }
try { } catch ({ message }) { } finally { debugger; }
const f = async <T,>(x?: T): Promise<void> => { await import("./w.js"); return void (x ?? (x as unknown satisfies object)); };
const o = { a, b: 1, [c]: 2, ...d, get e() { return 1; }, f() {}, g: function* named() {} };
o?.a?.[0]?.(...[1, , 2]);
a = b ? c : d; typeof a; delete o.a; new C(); tag\`x\${y}z\`; -a; a++; (a, b);
`;

interface N {
  forEachChild(cb: (c: N) => unknown, cbList?: (list: Iterable<N>) => unknown): unknown;
  getNamedChild(name: string): unknown;
  kind: number;
}

test("every property getter and forEachChild answer what the shipped client answers", () => {
  const dir = mkdtempSync(join(tmpdir(), "ncr-"));
  const file = join(dir, "a.ts");
  writeFileSync(file, SOURCE);
  const program = ad.createProgram([file], options7(), host);
  const sf = program.getSourceFile(file)! as unknown as N;
  expect(nodeChildReadsStatus()).toBe("patched");
  let proto = Object.getPrototypeOf(sf) as Record<string, unknown>;
  while (!Object.hasOwn(proto, "getNamedChild")) proto = Object.getPrototypeOf(proto) as Record<string, unknown>;
  const names = Object.getOwnPropertyNames(proto).filter((n) => Object.getOwnPropertyDescriptor(proto, n)!.get !== undefined);
  expect(names.length).toBeGreaterThan(80);
  const patchedNamed = proto["getNamedChild"] as (this: N, name: string) => unknown;
  const shipped = shippedChildReads()!;
  expect(patchedNamed).not.toBe(shipped.getNamedChild);
  let nodes = 0;
  let present = 0;
  const walk = (n: N): void => {
    nodes++;
    for (const name of names) {
      const want = shipped.getNamedChild.call(n, name);
      expect(patchedNamed.call(n, name)).toBe(want);
      if (want !== undefined) present++;
    }
    const kids: N[] = [];
    n.forEachChild((c) => {
      kids.push(c);
    });
    const before: unknown[] = [];
    shipped.forEachChild.call(n as never, (c: unknown) => void before.push(c));
    expect(kids.length).toBe(before.length);
    kids.forEach((c, i) => expect(c).toBe(before[i]));
    // the list-callback form, and a callback that stops the walk
    const lists: unknown[] = [];
    const listsBefore: unknown[] = [];
    n.forEachChild(() => undefined, (l) => void lists.push(l));
    shipped.forEachChild.call(n as never, () => undefined, (l: unknown) => void listsBefore.push(l));
    expect(lists.length).toBe(listsBefore.length);
    lists.forEach((l, i) => expect(l).toBe(listsBefore[i]));
    expect(n.forEachChild((c) => c)).toBe(shipped.forEachChild.call(n as never, (c: unknown) => c));
    for (const c of kids) walk(c);
  };
  walk(sf);
  expect(nodes).toBeGreaterThan(300);
  expect(present).toBeGreaterThan(300);
});

test("the install is idempotent and a node without the methods does not change the status", () => {
  const before = nodeChildReadsStatus();
  installNodeChildReads({});
  expect(nodeChildReadsStatus()).toBe(before);
});
