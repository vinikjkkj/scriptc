/* Free a little every window while staying busy, then go quiet: no single window frees enough to be worth a trim, all of them together do.
 * HOLES strings stay alternate with dropped ones, so the allocator has many free chunks to walk. tests/harness/heap-trim.test.ts reads the trims. */
const PARTS = 10;
const PER = 25;
const LEN = 8000;
const HOLES = 20000;
const BUSY_MS = 30;

function sleep(ms: number): Promise<void> {
  return new Promise<void>((resolve) => { setTimeout(() => { resolve(); }, ms); });
}

async function main(): Promise<void> {
  const kept: string[] = [];
  const holes: string[] = [];
  for (let i = 0; i < HOLES; i++) {
    const s = "h".repeat(2000) + ":" + String(i);
    if (i % 2 === 0) kept.push(s);
    else holes.push(s);
  }
  const parts: string[][] = [];
  for (let p = 0; p < PARTS; p++) {
    const part: string[] = [];
    for (let i = 0; i < PER; i++) part.push("x".repeat(LEN) + ":" + String(p * PER + i));
    parts.push(part);
    kept.push("k".repeat(LEN) + String(p));
  }
  holes.length = 0;
  await sleep(2000);
  console.log("held");
  for (let p = 0; p < PARTS; p++) {
    parts[p] = [];
    const until = Date.now() + BUSY_MS;
    while (Date.now() < until) { /* enough CPU that the gate asks again at every window */ }
    await sleep(250);
  }
  console.log("freed");
  await sleep(8000);
  console.log("done " + String(kept.length));
}

main().then(() => {}, (e: unknown) => { console.log("err " + String(e)); });
