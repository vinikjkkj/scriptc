// LAB control of the array census: two equal arrays and one in another order; an array read after the await and one that is not.
export {};
const gate = new Promise<void>((r) => setTimeout(r, 300));
const words: string[] = [];
for (let i = 0; i < 97; i++) words.push("w" + i);
function copy(reversed: boolean): string[] {
  const a = words.slice();
  if (reversed) a.reverse();
  return a;
}
const keep: string[][] = [];
for (let i = 0; i < 3; i++) keep.push(copy(i === 2)); // one call site: the groups are per allocation site

async function crossing(values: any[]): Promise<number> {
  await gate;
  return values.length;
}
async function readAfter(i: number): Promise<void> {
  const params: (string | number)[] = [];
  for (let j = 0; j < 201; j++) params.push(j % 2 === 0 ? i + j : "p" + j);
  const n = await crossing(params);
  if (i === 0) console.log("alias", n, params[2], params.length);
}
async function deadAfter(i: number): Promise<void> {
  const params: (string | number)[] = [];
  for (let j = 0; j < 303; j++) params.push(j % 2 === 0 ? i + j : "p" + j);
  const n = await crossing(params);
  if (i === 0) console.log("dead", n);
}
const all: Promise<void>[] = [];
for (let i = 0; i < 40; i++) all.push(readAfter(i), deadAfter(i));
const filler: number[][] = [];
for (let k = 0; k < 4000; k++) {
  const f: number[] = [];
  for (let j = 0; j < 128; j++) f.push(k * 1000 + j);
  filler.push(f);
}
await Promise.all(all);
console.log(keep.length, filler.length);
