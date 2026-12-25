// node:sqlite setAuthorizer, db.limits and the SQLTagStore.
import { DatabaseSync, constants } from "node:sqlite";

function show(label: string, f: () => unknown): void {
  try {
    console.log(label, f());
  } catch (e) {
    const err = e as Error & { code?: string; errcode?: number };
    console.log(label, err.name, err.message, err.code, err.errcode);
  }
}

const db = new DatabaseSync(":memory:");
db.exec("create table t(a, b)");
db.exec("insert into t values (1, 2), (3, 4)");
const seen: string[] = [];
db.setAuthorizer((code: number, p1: unknown, p2: unknown, name: unknown, trigger: unknown) => {
  seen.push(`${code} ${String(p1)} ${String(p2)} ${String(name)} ${String(trigger)}`);
  return code === constants.SQLITE_READ && p2 === "b" ? constants.SQLITE_IGNORE : code === constants.SQLITE_DELETE ? constants.SQLITE_DENY : constants.SQLITE_OK;
});
show("ignored", () => db.prepare("select a, b from t").all());
show("denied", () => db.exec("delete from t"));
console.log(seen);
db.setAuthorizer((): unknown => "no");
show("not-int", () => db.prepare("select 1"));
db.setAuthorizer(() => 7);
show("bad-code", () => db.prepare("select 1"));
db.setAuthorizer(() => {
  throw new Error("refused here");
});
show("throws", () => db.prepare("select 1"));
db.setAuthorizer(null);
show("cleared", () => db.prepare("select b from t").all());
const loose = db as unknown as { setAuthorizer(v: unknown): void };
show("type", () => loose.setAuthorizer(1));

const limits = db.limits as unknown as Record<string, number>;
console.log(JSON.stringify(limits));
limits["sqlLength"] = 20;
console.log(limits["sqlLength"], Object.keys(limits).length);
show("too-long", () => db.prepare("select 1234567890123456789012345"));
limits["column"] = Infinity;
console.log(limits["column"]);
show("negative", () => {
  limits["column"] = -1;
  return 0;
});
const small = new DatabaseSync(":memory:", { limits: { attach: 0 } });
show("attach", () => small.exec("attach ':memory:' as other"));
small.close();
limits["sqlLength"] = 1000000;

const store = db.createTagStore(2);
console.log(store.capacity, store.size, store.db === db);
const tag = store;
console.log(tag.run`insert into t values (${5}, ${6})`);
console.log(tag.get`select * from t where a = ${5}`);
console.log(tag.all`select * from t where a > ${0} and b > ${3}`);
for (const row of tag.iterate`select a from t where a < ${4}`) console.log(row);
console.log(tag.size);
tag.clear();
console.log(tag.size);
show("syntax", () => tag.get`selec ${1}`);
db.close();
show("closed", () => tag.get`select 1`);
