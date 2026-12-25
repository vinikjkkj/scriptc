// node:sqlite value conversion: integers past 2^53, BigInt mode, array rows, blobs and text.
import { DatabaseSync } from "node:sqlite";

function show(label: string, f: () => unknown): void {
  try {
    console.log(label, f());
  } catch (e) {
    const err = e as Error & { code?: string };
    console.log(label, err.name, err.message, err.code);
  }
}

const db = new DatabaseSync(":memory:");
db.exec("create table t(i integer, f real, s text, b blob, n)");
db.prepare("insert into t values (?, ?, ?, ?, ?)").run(9007199254740993n, 1e300, "a\u0000b", new Uint8Array([0, 255, 128]), null);
const q = db.prepare("select * from t");
show("number-mode", () => q.get());
q.setReadBigInts(true);
show("bigint-mode", () => q.get());
show("bigint-run", () => {
  const u = db.prepare("update t set n = 1");
  u.setReadBigInts(true);
  return u.run();
});
q.setReturnArrays(true);
show("arrays", () => q.get());
show("arrays-all", () => q.all());
const opt = db.prepare("select 1 as a, 2 as a", { returnArrays: true, readBigInts: true });
show("prepare-options", () => opt.all());
const big = new DatabaseSync(":memory:", { readBigInts: true, returnArrays: true });
show("database-options", () => big.prepare("select 5, 'x'").get());
show("blob-kind", () => {
  const row = db.prepare("select b from t").get() as { b: Uint8Array };
  return [Array.isArray(row.b), row.b.length, row.b[1], Object.prototype.toString.call(row.b)];
});
show("text-bytes", () => db.prepare("select cast(x'6180ff62' as text) as s, x'' as e").get());
show("float-int", () => db.prepare("select 2.0 as f, 1/3.0 as g, 9e99 * 9e99 as inf, typeof(?) as t").get(3));
big.close();
db.close();
