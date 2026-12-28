/* Hold a heap, let the loop trim around it, drop it with next to no work, then stay silent. The memory is freed after the last trim,
 * so only a trim the gate still owes can return it. tests/harness/heap-trim.test.ts times that trim and counts the loop's wake-ups. */
const BLOCKS = 4000;
const LEN = 8000;
const KEEP = 20;
const TAIL_MS = Number(process.env["CHURN_TAIL_MS"] !== undefined ? process.env["CHURN_TAIL_MS"] : "8000");

function sleep(ms: number): Promise<void> {
  return new Promise<void>((resolve) => { setTimeout(() => { resolve(); }, ms); });
}

async function main(): Promise<void> {
  const survivors: string[] = [];
  const held: string[] = [];
  for (let i = 0; i < BLOCKS; i++) {
    const s = "x".repeat(LEN) + ":" + String(i);
    held.push(s);
    if (i % KEEP === 0) survivors.push(s);
  }
  await sleep(1000);
  held.length = 0;
  console.log("dropped");
  await sleep(TAIL_MS);
  console.log("done " + String(survivors.length));
}

main().then(() => {}, (e: unknown) => { console.log("err " + String(e)); });
