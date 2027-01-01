// A live ring and one of its members left as a candidate each turn: a between-turns pass runs once the candidates reach the live nodes divided by
// the idle pace, so the number of passes over a fixed number of turns says which pace the collector has.
interface Link {
  next: Link | null;
  id: number;
}
const live: Link[] = [];
for (let i = 0; i < 300; i++) live.push({ next: null, id: i });
for (let i = 0; i < 300; i++) live[i]!.next = live[(i + 1) % 300]!;

const holder: { at: Link | null } = { at: null };
let sum = 0;
const turn = (): Promise<void> => new Promise<void>((resolve) => setImmediate(resolve));
async function main(): Promise<void> {
  process.stderr.write("[mark turns]\n");
  for (let t = 0; t < 2400; t++) {
    holder.at = live[t % 300]!;
    sum += holder.at.id;
    holder.at = null;
    await turn();
  }
  process.stderr.write("[mark end]\n");
  console.log(sum);
}
main();
