// A large live ring that every pass walks, and a few dead rings a turn: what the cycle collector does when its small passes free almost nothing,
// when they free a lot, and when the garbage comes all at once. The marks on stderr cut the collector's pass lines into phases.
interface Link {
  next: Link | null;
  id: number;
}
const live: Link[] = [];
for (let i = 0; i < 2000; i++) live.push({ next: null, id: i });
for (let i = 0; i < 2000; i++) live[i]!.next = live[(i + 1) % 2000]!;

const holder: { at: Link | null } = { at: null };
let cursor = 0;
let sum = 0;
// each of these leaves one member of the live ring as a candidate: its pass walks the whole ring and frees none of it
function touch(count: number): void {
  for (let i = 0; i < count; i++) {
    holder.at = live[cursor % 2000]!;
    sum += holder.at.id;
    holder.at = null;
    cursor++;
  }
}
function deadRing(size: number): void {
  const head: Link = { next: null, id: 1 };
  let tail = head;
  for (let i = 1; i < size; i++) {
    const link: Link = { next: null, id: 1 };
    tail.next = link;
    tail = link;
  }
  tail.next = head;
  sum += head.id;
}
const turn = (): Promise<void> => new Promise<void>((resolve) => setImmediate(resolve));
async function phase(name: string, turns: number, dead: number): Promise<void> {
  process.stderr.write(`[mark ${name}]\n`);
  for (let t = 0; t < turns; t++) {
    touch(40);
    deadRing(dead);
    await turn();
  }
}
async function main(): Promise<void> {
  await phase("sparse", 400, 2);
  await phase("paying", 400, 64);
  await phase("backed", 400, 2);
  await phase("burst", 100, 500);
  await phase("again", 400, 2);
  process.stderr.write("[mark silence]\n");
  await new Promise<void>((resolve) => setTimeout(resolve, 600));
  process.stderr.write("[mark end]\n");
  console.log(sum);
}
main();
