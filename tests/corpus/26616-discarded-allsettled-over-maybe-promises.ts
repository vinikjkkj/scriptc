// A discarded allSettled over maybe-promises of different payloads, interleaved with a ticker.
class Queue {
  upload: Promise<void> | null = null;
  replenish: Promise<number> | null = null;
  other: Promise<string> | undefined = undefined;
  tail: Promise<void> = Promise.resolve();
  async hold(label: string): Promise<void> {
    await Promise.allSettled([this.upload, this.replenish, this.other, this.tail]);
    console.log("held", label);
  }
}
function ticks(label: string, n: number): void {
  let p: Promise<void> = Promise.resolve();
  for (let i = 0; i < n; i++) p = p.then(() => console.log(label, i));
}
async function fail(): Promise<number> {
  await null;
  throw new Error("no");
}
async function late(turns: number): Promise<string> {
  for (let i = 0; i < turns; i++) await null;
  console.log("late done");
  return "x";
}
async function main(): Promise<void> {
  const q = new Queue();
  ticks("a", 4);
  await q.hold("empty");
  q.replenish = fail();
  q.other = late(5);
  ticks("b", 10);
  await q.hold("full");
  void Promise.allSettled([fail(), late(2)]);
  Promise.allSettled([late(1)]);
  ticks("c", 6);
  await (Promise.allSettled([q.tail, q.upload]));
  console.log("end");
}
void main();
