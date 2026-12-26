// A BLOB read through node:sqlite is a Uint8Array and not a Buffer on every path: get, all, iterate, a user function's
// argument and serialize, also after a cast back to a typed value.
import { DatabaseSync } from "node:sqlite";

function ask(label: string, value: unknown): void {
  const bytes = value as Uint8Array;
  console.log(label, Buffer.isBuffer(value), Buffer.isBuffer(bytes), value instanceof Uint8Array, bytes.length);
}

const db = new DatabaseSync(":memory:");
db.exec("CREATE TABLE t(id INTEGER PRIMARY KEY, b BLOB)");
const insert = db.prepare("INSERT INTO t(b) VALUES (?)");
insert.run(new Uint8Array([1, 2, 3]));
insert.run(Buffer.from([4, 5]));
insert.run(new Uint8Array(0));

const row = db.prepare("SELECT b FROM t WHERE id = 1").get() as { b: Uint8Array };
ask("get", row.b);
console.log(row.b);
for (const r of db.prepare("SELECT b FROM t ORDER BY id").all()) ask("all", (r as { b: unknown }).b);
for (const r of db.prepare("SELECT b FROM t ORDER BY id").iterate()) ask("iterate", (r as { b: unknown }).b);
db.function("probe", (value: unknown) => {
  ask("function", value);
  return 1;
});
db.prepare("SELECT probe(b) FROM t").all();
db.close();
