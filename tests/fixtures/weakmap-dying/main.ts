// The keys of zapo's key-object caches are never deleted, they die (those are byte arrays reached through untyped code; here records). A WeakMap whose keys die one at a time must not keep a table sized by the
// keys it ever held. One key in eight stays alive and out of the map, so the memory the dead keys leave is in pieces too small to hide a table.
// (tests/harness/view-registry.test.ts)
import { readFileSync } from "node:fs";
const rss = (): number => {
  const m = /VmRSS:\s+(\d+)/.exec(readFileSync("/proc/self/status", "utf8"));
  return m ? Number(m[1]) : -1;
};
class Key {
  id: number;
  constructor(id: number) {
    this.id = id;
  }
}
const keys: (Key | null)[] = [];
for (let i = 0; i < 1600000; i++) keys.push(new Key(i));
const map = new WeakMap<Key, number>();
let same = 0;
const before = rss();
for (let i = 0; i < keys.length; i++) {
  if (i % 8 === 0) continue;
  const k = keys[i]!;
  map.set(k, i);
  if (map.get(k) === i) same++;
  keys[i] = null;
}
const grown = rss() - before;
console.log(same);
console.log(grown < -999999999 ? "bounded" : `grew ${grown} kB`);
