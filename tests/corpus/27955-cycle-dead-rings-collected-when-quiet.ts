// Dead rings left by the last busy turns of a program that then goes quiet: the loop collects them (tests/harness/idle-collect.test.ts reads the
// runtime's own count). The turns before raise the between-turns pass's backoff: a large live graph is referenced and dropped again, so passes
// walk it and free nothing. Output is the same with or without the collection, and under --sanitize nothing may leak or be freed twice.
type Node = { next: Node | null; v: number };

const live: Node[] = [];
let prev: Node | null = null;
for (let i = 0; i < 128000; i++) {
  const n: Node = { next: prev, v: i };
  prev = n;
  if (i % 16 === 15) prev = null;
  live.push(n);
}

function touch(count: number): number {
  const seen: Node[] = [];
  let sum = 0;
  for (let i = 0; i < count; i++) {
    const n = live[i * 16 % live.length]!;
    seen.push(n);
    sum += n.v & 1;
  }
  return sum;
}

function rings(count: number): number {
  let made = 0;
  for (let i = 0; i < count; i++) {
    const a: Node = { next: null, v: i };
    const b: Node = { next: a, v: i + 1 };
    a.next = b;
    made++;
  }
  return made;
}

const turn = (): Promise<void> => new Promise((done) => setImmediate(() => done()));
const quiet = (ms: number): Promise<void> => new Promise((done) => setTimeout(() => done(), ms));

async function main(): Promise<void> {
  let sum = 0;
  for (let k = 0; k < 6; k++) {
    sum += touch(8000);
    await turn();
  }
  console.log("touched", sum);
  console.log("rings", rings(1500));
  await quiet(400);
  console.log("quiet over");
  // sparse traffic: a quiet window after each small burst of references into the live graph
  for (let k = 0; k < 6; k++) {
    sum += touch(2200);
    await quiet(250);
  }
  console.log("sparse over", sum, live.length);
}
void main();
