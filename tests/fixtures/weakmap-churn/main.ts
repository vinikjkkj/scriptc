// The table of a WeakMap is sized by the keys it holds, not by the keys it ever held: each of 800,000 live objects is set and deleted, one at
// a time, and the resident size must not move with their number (tests/harness/view-registry.test.ts).
import { readFileSync } from "node:fs";
class Key {
  id: number;
  constructor(id: number) {
    this.id = id;
  }
}
const rss = (): number => {
  const m = /VmRSS:\s+(\d+)/.exec(readFileSync("/proc/self/status", "utf8"));
  return m ? Number(m[1]) : -1;
};
const keys: Key[] = [];
for (let i = 0; i < 800000; i++) keys.push(new Key(i));
const map = new WeakMap<Key, number>();
let same = 0;
const before = rss();
for (let i = 0; i < keys.length; i++) {
  const k = keys[i]!;
  map.set(k, i);
  if (map.get(k) === i) same++;
  map.delete(k);
}
const grown = rss() - before;
console.log(same, map.has(keys[0]!) ? 1 : 0);
console.log(grown < -999999999 ? "bounded" : `grew ${grown} kB`);
