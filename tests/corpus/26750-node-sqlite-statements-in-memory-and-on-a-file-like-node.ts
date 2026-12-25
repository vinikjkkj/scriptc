// node:sqlite, run/get/all/columns and the database's own members, on :memory: and on a file.
import { DatabaseSync } from "node:sqlite";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, basename } from "node:path";

function exercise(path: string): void {
  const db = new DatabaseSync(path);
  console.log(db.isOpen, db.isTransaction);
  console.log(db.location() === null ? null : basename(String(db.location())).startsWith("scr-ns-"));
  db.exec("create table t(id integer primary key autoincrement, name text unique, score real, data blob)");
  const insert = db.prepare("insert into t(name, score, data) values (?, ?, ?)");
  console.log(insert.run("ann", 1.5, new Uint8Array([1, 2, 3])));
  console.log(insert.run("bo", 2, null));
  console.log(insert.run("čé ☃", -0.25, new Uint8Array(0)));
  console.log(insert.sourceSQL);
  console.log(insert.expandedSQL);
  const all = db.prepare("select * from t order by id");
  console.log(all.all());
  console.log(db.prepare("select * from t where id = ?").get(1));
  console.log(db.prepare("select * from t where id = ?").get(99));
  console.log(db.prepare("select name, name from t where id = 1").get());
  console.log(db.prepare("create table u(a)").get());
  console.log(db.prepare("select 1 as x").run());
  console.log(all.columns());
  db.exec("begin");
  console.log(db.isTransaction);
  db.exec("delete from t; rollback");
  console.log(db.isTransaction, db.prepare("select count(*) as n from t").get());
  console.log(db.prepare("pragma journal_mode = wal").get());
  console.log(db.prepare("pragma foreign_keys").get(), db.prepare("pragma cache_size").get());
  console.log(db.prepare("pragma synchronous").get(), db.prepare("pragma busy_timeout").get());
  console.log(db.prepare("pragma recursive_triggers").get());
  db.close();
  console.log(db.isOpen);
  db.open();
  console.log(db.isOpen, db.prepare("select count(*) as n from sqlite_master").get());
  db.close();
}

exercise(":memory:");
const file = join(tmpdir(), `scr-ns-${process.pid}.db`);
exercise(file);
const again = new DatabaseSync(file, { readOnly: true });
console.log(again.prepare("select id, name from t order by id").all());
try {
  again.exec("delete from t");
} catch (e) {
  const err = e as Error & { code?: string; errcode?: number; errstr?: string };
  console.log(err.name, err.message, err.code, err.errcode, err.errstr);
}
again.close();
for (const suffix of ["", "-wal", "-shm"]) rmSync(file + suffix, { force: true });
