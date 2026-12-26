// The cycle collector may wait longer after passes over a large live graph that free nothing. A dead ring that owns a large
// Buffer must still come back: new Buffer storage counts as heap growth, so the peak stays near what it was.
import { readFileSync } from "node:fs";

// Resident bytes where the system says (Linux); 0 elsewhere, where the bound then holds trivially.
function rss(): number {
  try {
    const m = /VmRSS:\s+(\d+)/.exec(readFileSync("/proc/self/status", "utf8"));
    return m ? Number(m[1]) * 1024 : 0;
  } catch {
    return 0;
  }
}
interface Ring {
  next: Ring | null;
  data: Buffer | null;
  id: number;
}
const live: Ring[] = [];
for (let i = 0; i < 20000; i++) {
  const a: Ring = { next: null, data: null, id: i };
  const b: Ring = { next: a, data: null, id: i };
  a.next = b;
  live.push(a);
}
function touch(i: number): number {
  const r = live[i % live.length];
  return r?.next?.id ?? 0;
}
async function quiet(): Promise<number> {
  let sum = 0;
  for (let turn = 0; turn < 400; turn++) {
    for (let i = 0; i < 200; i++) sum += touch(turn * 200 + i);
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  return sum;
}
function deadRing(i: number): number {
  const a: Ring = { next: null, data: Buffer.alloc(1 << 20, 1), id: i };
  const b: Ring = { next: a, data: null, id: i };
  a.next = b;
  return a.data?.[1000] ?? 0;
}
async function burst(): Promise<void> {
  console.log(await quiet());
  let seen = 0;
  let peak = 0;
  for (let i = 0; i < 600; i++) {
    seen += deadRing(i);
    if (i % 4 === 0) await new Promise<void>((resolve) => setImmediate(resolve));
    if (i % 20 === 0) peak = Math.max(peak, rss());
  }
  console.log(seen, peak < 300 * 1024 * 1024 ? "bounded" : "grew " + Math.round(peak / 1048576));
  for (let c = 0; c < 50; c++) {
    const graph: Ring[] = [];
    for (let i = 0; i < 4000; i++) {
      const a: Ring = { next: null, data: null, id: i };
      const b: Ring = { next: a, data: null, id: i };
      a.next = b;
      graph.push(a);
    }
    await new Promise<void>((resolve) => setImmediate(resolve));
    if (c % 10 === 9) peak = Math.max(peak, rss());
  }
  console.log(live.length, peak < 300 * 1024 * 1024 ? "flat" : "grew " + Math.round(peak / 1048576));
}
burst();
