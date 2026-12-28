// The arena is emptied, the program goes silent long enough for the quiet sweep to hand its free pages back, and the same shapes are
// built on it again: every value must read as it was written.
class Cell {
  peer: Cell | null = null;
  id = 0;
  weight = 0;
}

const N = Number(process.env["CELLS"] !== undefined ? process.env["CELLS"] : "120000");
const KEEP = 997; // survivors far enough apart that whole pages lie free between them

function build(salt: number): Cell[] {
  const out: Cell[] = [];
  for (let i = 0; i < N; i++) {
    const c = new Cell();
    c.id = i + salt;
    c.weight = (i % 13) + salt;
    if (i % 3 === 0 && i > 0) c.peer = out[i - 1]!;
    out.push(c);
  }
  return out;
}

function sum(cells: Cell[]): number {
  let t = 0;
  for (const c of cells) t = (t + c.id + c.weight + (c.peer !== null ? c.peer.id : 0)) % 1000003;
  return t;
}

function sleep(ms: number): Promise<void> {
  return new Promise<void>((resolve) => { setTimeout(() => { resolve(); }, ms); });
}

async function main(): Promise<void> {
  const survivors: Cell[] = [];
  for (let round = 1; round <= 3; round++) {
    let burst = build(round * 7);
    console.log("built " + String(round) + " " + String(sum(burst)));
    for (let i = 0; i < burst.length; i += KEEP) survivors.push(burst[i]!);
    burst = [];
    console.log("silent " + String(burst.length));
    await sleep(2500);
    console.log("kept " + String(survivors.length) + " " + String(sum(survivors)));
  }
}

main().then(() => {}, (e: unknown) => { console.log("err " + String(e)); });
