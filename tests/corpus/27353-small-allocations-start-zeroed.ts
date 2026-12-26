// Small objects are served from the allocator's per-thread cache, so a fresh one reuses a block that held other bytes a moment
// ago. Everything JavaScript says starts at zero must still do so, and everything filled at construction must read back whole.
function dirty(n: number): number {
  let sum = 0;
  for (let i = 0; i < 40; i++) {
    const b = Buffer.alloc(n, 0xab);
    sum += b[0] ?? 0;
  }
  return sum;
}
const sizes = [0, 1, 7, 16, 100, 511, 512, 513, 900, 1031, 1033, 4096];
for (const n of sizes) {
  dirty(n);
  const fresh = Buffer.alloc(n);
  const typed = new Uint8Array(n);
  const wide = new Float64Array(n >> 3);
  let bad = 0;
  for (let i = 0; i < n; i++) bad += (fresh[i] ?? 0) + (typed[i] ?? 0);
  for (let i = 0; i < wide.length; i++) bad += wide[i] ?? 0;
  dirty(n);
  const text = Buffer.from("x".repeat(n), "utf8");
  const copy = new Uint8Array(text);
  const cut = typed.slice(0, n);
  const view = text.subarray(0, n);
  dirty(n);
  console.log(n, bad, text.length, text[n - 1] ?? -1, copy[n - 1] ?? -1, cut.length, cut[n - 1] ?? -1, view.length);
}
const maps: Map<string, number>[] = [];
for (let i = 0; i < 2000; i++) {
  const m = new Map<string, number>();
  if (i % 2 === 0) m.set("k" + i, i);
  maps.push(m);
  if (maps.length > 3) maps.shift();
}
console.log(maps.map((m) => m.size).join(" "));
async function step(i: number): Promise<number> {
  await null;
  return i;
}
async function run(): Promise<void> {
  let total = 0;
  for (let i = 0; i < 2000; i++) total += await step(i);
  console.log(total);
}
run();
