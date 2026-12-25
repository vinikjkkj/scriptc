// node:sqlite held as `unknown`: the module awaited, the constructor read by name and the database used through an
// interface of the program's own (zapo store-sqlite's openNodeSqlite and namedConstructor), plus the other module shapes.
import sqliteDefault from "node:sqlite";
import * as sqliteNs from "node:sqlite";
import { createRequire } from "node:module";

interface StatementLike {
  run(...params: unknown[]): unknown;
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
}
interface DatabaseLike {
  exec(sql: string): void;
  prepare?(sql: string): StatementLike;
  query?(sql: string): StatementLike;
  close(): void;
}

const NODE_SQLITE_MODULE = "node:sqlite";

function namedConstructor(loaded: unknown, exportName: string): new (path: string) => DatabaseLike {
  if (!loaded || typeof loaded !== "object") {
    throw new Error("invalid module export");
  }
  const ctor = (loaded as Record<string, unknown>)[exportName];
  if (typeof ctor !== "function") {
    throw new Error("invalid module export");
  }
  return ctor as new (path: string) => DatabaseLike;
}

function statementFor(db: DatabaseLike, sql: string): StatementLike {
  const prepare = db.prepare ?? db.query;
  if (!prepare) {
    throw new Error("no prepare");
  }
  const statement = prepare.call(db, sql);
  if (!statement || typeof statement.run !== "function" || typeof statement.get !== "function" || typeof statement.all !== "function") {
    throw new Error("invalid statement");
  }
  return statement;
}

async function open(path: string): Promise<void> {
  let loaded: unknown;
  try {
    loaded = await import(NODE_SQLITE_MODULE);
  } catch {
    throw new Error("unavailable");
  }
  console.log(typeof loaded, Object.keys(loaded as object));
  const DatabaseSync = namedConstructor(loaded, "DatabaseSync");
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = wal");
  db.exec("PRAGMA busy_timeout = 5000");
  db.exec("create table t(a, b)");
  console.log(statementFor(db, "insert into t values (?, ?)").run(1, "one"));
  console.log(statementFor(db, "select * from t").get());
  console.log(statementFor(db, "select * from t where a = ?").get(2));
  console.log(statementFor(db, "select * from t").all());
  db.close();
}

async function main(): Promise<void> {
  await open(":memory:");
  const required = createRequire(import.meta.url)("node:sqlite") as Record<string, unknown>;
  console.log(Object.keys(required));
  console.log(Object.keys(sqliteNs), Object.keys(sqliteDefault));
  console.log(required["DatabaseSync"] === sqliteNs.DatabaseSync, sqliteDefault.DatabaseSync === sqliteNs.DatabaseSync);
  console.log(typeof required["backup"], typeof sqliteNs.constants, sqliteNs.constants.SQLITE_DENY);
  const db = new sqliteDefault.DatabaseSync(":memory:");
  console.log(db.prepare("select 1 as one").get());
  db.close();
  const other = new sqliteNs.DatabaseSync(":memory:");
  console.log(other.isOpen);
  other.close();
  const literal = await import("node:sqlite");
  const third = new literal.DatabaseSync(":memory:");
  console.log(third.prepare("select 3 as three").all());
  third.close();
}

main();
