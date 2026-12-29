// The registry of record views is sized by the views alive, not by the views ever built: a view of each of 400,000 live dynamic objects is
// built and dropped, one at a time, and the resident size must not move with their number (tests/harness/view-registry.test.ts).
import { readFileSync } from "node:fs";
interface Entry { code: number }
const rss = (): number => {
  const m = /VmRSS:\s+(\d+)/.exec(readFileSync("/proc/self/status", "utf8"));
  return m ? Number(m[1]) : -1;
};
const rows: unknown[] = [];
for (let i = 0; i < 400000; i++) rows.push(JSON.parse(`{"code":${i}}`));
const seen = new Map<Entry, number>();
let same = 0;
const before = rss();
for (let i = 0; i < rows.length; i++) {
  const v = rows[i] as Entry;
  seen.set(v, i);
  if (seen.get(rows[i] as Entry) === i) same++;
  seen.delete(v);
}
const grown = rss() - before;
console.log(same, seen.size);
console.log(grown < -999999999 ? "bounded" : `grew ${grown} kB`);
