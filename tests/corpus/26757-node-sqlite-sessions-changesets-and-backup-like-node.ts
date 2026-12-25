// node:sqlite createSession, applyChangeset and backup().
import { DatabaseSync, backup, constants } from "node:sqlite";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

function show(label: string, f: () => unknown): void {
  try {
    console.log(label, f());
  } catch (e) {
    const err = e as Error & { code?: string; errcode?: number };
    console.log(label, err.name, err.message, err.code, err.errcode);
  }
}

const schema = "create table t(id integer primary key, v text); create table u(id integer primary key)";
const source = new DatabaseSync(":memory:");
const target = new DatabaseSync(":memory:");
source.exec(schema);
target.exec(schema);
const session = source.createSession();
const onlyU = source.createSession({ table: "u" });
source.exec("insert into t values (1, 'a'), (2, 'b'); insert into u values (9)");
const changeset = session.changeset();
console.log(changeset.length > 0, session.patchset().length > 0, onlyU.changeset().length < changeset.length);
show("apply", () => target.applyChangeset(changeset));
console.log(target.prepare("select * from t").all(), target.prepare("select * from u").all());
const kinds: number[] = [];
show("conflict-abort", () => target.applyChangeset(changeset));
show("conflict-omit", () =>
  target.applyChangeset(changeset, {
    onConflict: (kind: number) => {
      kinds.push(kind);
      return constants.SQLITE_CHANGESET_OMIT;
    },
  }),
);
console.log(kinds);
target.exec("delete from t; delete from u");
show("filtered", () => target.applyChangeset(changeset, { filter: (name: string) => name === "u" }));
console.log(target.prepare("select * from t").all(), target.prepare("select * from u").all());
show("garbage", () => target.applyChangeset(new Uint8Array([1, 2, 3])));
show("not-bytes", () => target.applyChangeset("x" as unknown as Uint8Array));
session.close();
show("closed-session", () => session.changeset());
show("closed-twice", () => session.close());

async function main(): Promise<void> {
  const file = join(tmpdir(), `scr-ns-backup-${process.pid}.db`);
  source.exec("create table big(x); with recursive c(i) as (select 1 union all select i + 1 from c where i < 2000) insert into big select randomblob(400) from c");
  const steps: number[] = [];
  const pages = await backup(source, file, {
    rate: 50,
    progress: (p: { totalPages: number; remainingPages: number }) => steps.push(p.totalPages - p.remainingPages),
  });
  console.log(pages > 100, steps.length === Math.ceil(pages / 50) - 1, steps[0]);
  const copy = new DatabaseSync(file);
  console.log(copy.prepare("select count(*) as n from big").get(), copy.prepare("select * from t").all());
  copy.close();
  console.log(await backup(source, file));
  try {
    await backup(source, "./no-such-directory/x.db");
  } catch (e) {
    const err = e as Error & { code?: string; errcode?: number };
    console.log(err.message, err.code, err.errcode);
  }
  source.close();
  show("backup-closed", () => backup(source, file));
  target.close();
  rmSync(file, { force: true });
}

main();
