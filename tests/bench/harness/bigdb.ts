/* LAB (ram10): the first request after a silence, on a database of about 130 MB. argv: <db> make | <db> run <silences> <silence ms>.
 * The cache is filled once by reading the whole table; each request is then 400 point lookups of a fixed hot set, or (every other one) a range of 4000 rows. */
import Database from "better-sqlite3";

const sleep = (ms: number): Promise<void> => new Promise<void>((r) => setTimeout(() => r(), ms));

async function main(): Promise<void> {
  const db = new Database(process.argv[2]);
  db.pragma("journal_mode = WAL");
  if (process.argv[3] === "make") {
    db.exec("create table t(id integer primary key, payload text)");
    const ins = db.prepare("insert into t(payload) values(?)");
    const blob = "y".repeat(1000);
    db.exec("BEGIN");
    for (let i = 0; i < 125000; i++) ins.run(blob + String(i));
    db.exec("COMMIT");
    db.pragma("wal_checkpoint(TRUNCATE)");
    console.log("made");
  } else {
    const n = Number(process.argv[4]);
    const wait = Number(process.argv[5]);
    const one = db.prepare("select length(payload) as l from t where id = ?");
    const range = db.prepare("select sum(length(payload)) as l from t where id between ? and ?");
    const all = db.prepare("select sum(length(payload)) as l from t");
    all.get();
    const point = (): void => {
      for (let i = 0; i < 400; i++) one.get(((i * 311) % 125000) + 1);
    };
    const wide = (): void => {
      range.get(50000, 54000);
    };
    point();
    wide();
    for (let i = 0; i < n; i++) {
      await sleep(wait);
      const kind = i % 2;
      const t0 = performance.now();
      if (kind === 0) point();
      else wide();
      const first = performance.now() - t0;
      const t1 = performance.now();
      if (kind === 0) point();
      else wide();
      console.log("BIG kind=" + (kind === 0 ? "point" : "wide") + " first_ms=" + first.toFixed(3) + " second_ms=" + (performance.now() - t1).toFixed(3));
    }
  }
  db.close();
}

void main();
