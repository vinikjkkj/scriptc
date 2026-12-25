// node:sqlite db.function and db.aggregate, including the errors a callback raises.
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
db.exec("create table t(n integer)");
db.exec("insert into t values (1), (2), (3), (4)");
db.function("two", (a: unknown, b: unknown) => `${String(a)}+${String(b)}`);
show("two", () => db.prepare("select two(n, 'x') as r from t where n < 3").all());
show("arity", () => db.prepare("select two(1) as r").get());
db.function("count_args", { varargs: true }, (...a: unknown[]) => a.length);
show("varargs", () => db.prepare("select count_args(1, 2, 3) as r, count_args() as z").get());
db.function("kind", { useBigIntArguments: true, deterministic: true }, (a: unknown) => typeof a);
show("bigargs", () => db.prepare("select kind(1) as i, kind(1.5) as f, kind(null) as n, kind('s') as s").get());
db.function("ret", (w: unknown): unknown => {
  if (w === 0) return undefined;
  if (w === 1) return 10n;
  if (w === 2) return new Uint8Array([7]);
  if (w === 3) return true;
  return {};
});
show("returns", () => db.prepare("select ret(0) as u, ret(1) as b, ret(2) as v").get());
show("bad-bool", () => db.prepare("select ret(3)").get());
show("bad-obj", () => db.prepare("select ret(4)").get());
db.function("huge", () => 2n ** 70n);
show("huge", () => db.prepare("select huge()").get());
db.function("later", async () => 1);
show("async", () => db.prepare("select later()").get());
db.function("boom", () => {
  throw new RangeError("boom inside");
});
show("boom-get", () => db.prepare("select boom()").get());
show("boom-all", () => db.prepare("select boom() from t").all());
show("boom-run", () => db.prepare("select boom()").run());
show("boom-exec", () => db.exec("select boom()"));
show("name-type", () => db.function(1 as unknown as string, () => 1));
show("fn-type", () => db.function("x", 1 as unknown as () => number));
const wrong: Record<string, unknown> = { varargs: 1 };
show("options-type", () => db.function("x", wrong as object, () => 1));
db.aggregate("total", { start: 0, step: (acc: number, v: number) => acc + v });
show("total", () => db.prepare("select total(n) as r from t").get());
db.aggregate("joined", {
  start: () => [] as string[],
  step: (acc: string[], v: unknown) => [...acc, String(v)],
  result: (acc: string[]) => acc.join("|"),
});
show("joined", () => db.prepare("select joined(n) as r from t").get());
show("joined-empty", () => db.prepare("select joined(n) as r from t where n > 100").get());
db.aggregate("win", { start: 0, step: (acc: number, v: number) => acc + v, inverse: (acc: number, v: number) => acc - v });
show("window", () => db.prepare("select win(n) over (order by n rows between 1 preceding and current row) as r from t").all());
show("no-window", () => db.prepare("select total(n) over () from t").all());
const loose = db as unknown as { aggregate(name: string, options: unknown): void };
show("no-start", () => loose.aggregate("z", { step: (a: number) => a }));
show("no-step", () => loose.aggregate("z", { start: 1 }));
db.aggregate("bad", {
  start: 0,
  step: () => {
    throw new TypeError("step failed");
  },
});
show("bad-step", () => db.prepare("select bad(n) from t").get());
db.close();
