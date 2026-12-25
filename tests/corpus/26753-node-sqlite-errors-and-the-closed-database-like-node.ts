// node:sqlite argument errors, the closed database and finalized statements.
import { DatabaseSync, StatementSync } from "node:sqlite";

function show(label: string, f: () => unknown): void {
  try {
    console.log(label, f());
  } catch (e) {
    const err = e as Error & { code?: string; errcode?: number; errstr?: string };
    console.log(label, err.name, err.message, err.code, err.errcode, err.errstr, Object.keys(err));
  }
}

const Ctor = DatabaseSync as unknown as (...a: unknown[]) => unknown;
show("no-new", () => Ctor(":memory:"));
const Statement: unknown = StatementSync;
show("illegal", () => new (Statement as new () => { all(): unknown })());
show("path", () => new DatabaseSync(5 as unknown as string));
show("path-nul", () => new DatabaseSync("a\u0000b"));
show("options", () => new DatabaseSync(":memory:", 1 as unknown as object));
const wrong: Record<string, unknown> = { readOnly: 1 };
show("readOnly", () => new DatabaseSync(":memory:", wrong as object));
show("timeout", () => new DatabaseSync(":memory:", { timeout: 1.5 }));
show("cantopen", () => new DatabaseSync("./no-such-directory/x.db"));
const later = new DatabaseSync(":memory:", { open: false });
console.log(later.isOpen);
show("closed-exec", () => later.exec("select 1"));
show("closed-prepare", () => later.prepare("select 1"));
show("closed-close", () => later.close());
show("closed-location", () => later.location());
show("closed-tx", () => later.isTransaction);
later.open();
show("twice", () => later.open());
later.exec("create table t(a)");
later.exec("insert into t values (1), (2)");
const st = later.prepare("select a from t");
const it = st.iterate() as unknown as { next(): unknown };
show("it1", () => it.next());
later.close();
show("fin-all", () => st.all());
show("fin-run", () => st.run());
show("fin-sql", () => st.sourceSQL);
show("fin-set", () => st.setReadBigInts(true));
show("fin-columns", () => st.columns());
show("fin-next", () => it.next());
later.open();
show("fin-after-reopen", () => st.get());
later.close();
