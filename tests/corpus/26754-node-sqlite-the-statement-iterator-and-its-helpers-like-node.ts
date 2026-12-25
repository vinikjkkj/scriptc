// node:sqlite StatementSync.iterate: for-of, spread, next/return, invalidation and the iterator helpers.
import { DatabaseSync } from "node:sqlite";

const db = new DatabaseSync(":memory:");
db.exec("create table t(v integer)");
db.exec("insert into t values (1), (2), (3), (4)");
const st = db.prepare("select v from t order by v");
type Row = { v: number };
for (const row of st.iterate()) console.log(row);
for (const row of st.iterate()) {
  console.log("first only", row);
  break;
}
console.log([...st.iterate()]);
const it = st.iterate() as unknown as {
  next(): unknown;
  return(): unknown;
  toArray(): unknown[];
  map(f: (r: Row, i: number) => unknown): { toArray(): unknown[] };
  filter(f: (r: Row) => boolean): { take(n: number): { toArray(): unknown[] } };
};
console.log(it.next(), it.next());
console.log(it.return());
console.log(it.next());
const again = () => st.iterate() as unknown as typeof it & {
  drop(n: number): { toArray(): unknown[] };
  some(f: (r: Row) => boolean): boolean;
  every(f: (r: Row) => boolean): boolean;
  find(f: (r: Row) => boolean): unknown;
  forEach(f: (r: Row) => void): void;
  reduce(f: (acc: number, r: Row) => number, start?: number): number;
  flatMap(f: (r: Row) => number[]): { toArray(): unknown[] };
};
console.log(again().map((r, i) => r.v * 10 + i).toArray());
console.log(again().filter((r) => r.v % 2 === 0).take(1).toArray());
console.log(again().drop(2).toArray());
console.log(again().some((r) => r.v === 2), again().every((r) => r.v > 1), again().find((r) => r.v > 2));
again().forEach((r) => console.log("each", r.v));
console.log(again().reduce((acc, r) => acc + r.v, 100));
console.log(again().flatMap((r) => [r.v, -r.v]).toArray());
const open = st.iterate() as unknown as typeof it;
console.log(open.next());
st.get();
try {
  open.next();
} catch (e) {
  const err = e as Error & { code?: string };
  console.log(err.message, err.code);
}
db.close();
