// node:sqlite parameter binding: anonymous, numbered and named parameters, and every refusal.
import { DatabaseSync } from "node:sqlite";

function show(label: string, f: () => unknown): void {
  try {
    console.log(label, f());
  } catch (e) {
    const err = e as Error & { code?: string; errcode?: number };
    console.log(label, err.name, err.message, err.code, err.errcode);
  }
}

const db = new DatabaseSync(":memory:");
const two = db.prepare("select ? as a, ? as b");
show("positional", () => two.get(1, "x"));
show("missing", () => two.get(1));
show("extra", () => two.get(1, 2, 3));
show("bool", () => two.get(true, 2));
show("undef", () => two.get(1, undefined));
show("big", () => two.get(5n, -5n));
show("toobig", () => two.get(2n ** 64n));
show("view", () => two.get(new Uint8Array([9, 8]), null));
show("array", () => two.get([1, 2]));
show("numbered", () => db.prepare("select ?2 as b, ?1 as a").get("first", "second"));
const named = db.prepare("select :a as a, $b as b, @c as c");
show("full", () => named.get({ ":a": 1, $b: 2, "@c": 3 }));
show("bare", () => named.get({ a: 1, b: 2, c: 3 }));
show("partial", () => named.get({ a: 1 }));
show("unknown", () => named.get({ a: 1, zz: 2 }));
named.setAllowUnknownNamedParameters(true);
show("unknown-allowed", () => named.get({ a: 1, zz: 2 }));
named.setAllowBareNamedParameters(false);
show("bare-off", () => named.get({ a: 1 }));
show("conflict", () => db.prepare("select $a as x, :a as y").get({ a: 1 }));
show("mixed", () => db.prepare("select :a as a, ? as b, ? as c").get({ a: "n" }, "p", "q"));
show("proto-column", () => db.prepare("select 1 as __proto__, 2 as constructor").get());
show("setter", () => named.setReadBigInts(1 as unknown as boolean));
show("sql-type", () => db.prepare(1 as unknown as string));
show("exec-type", () => db.exec(undefined as unknown as string));
show("syntax", () => db.prepare("selec 1"));
show("dqs", () => db.prepare('select "nocol"'));
show("empty", () => db.prepare("").run());
show("multi", () => db.prepare("select 1 as one; select 2 as two").all());
db.exec("create table u(a unique)");
const ins = db.prepare("insert into u values (?)");
show("first", () => ins.run(1));
show("unique", () => ins.run(1));
show("after", () => ins.run(2));
db.close();
