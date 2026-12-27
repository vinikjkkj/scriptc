// Thousands of aborts with a timer between them: each signal, its listener cycle and its reason error are dead after the turn.
const rounds = Number(process.env["ROW_ROUNDS"] ?? "3000");
const kept: unknown[] = [];
const keep = process.env["ROW_KEEP"] === "1";
let fired = 0;
let messages = 0;

function one(i: number): void {
  const c = new AbortController();
  const s = c.signal;
  s.addEventListener("abort", () => {
    fired += s.aborted ? 1 : 0;
    c.abort();
  });
  if (i % 2 === 0) c.abort(new Error("round " + String(i)));
  else c.abort();
  messages += (s.reason as Error).message.length > 0 ? 1 : 0;
  if (keep) kept.push(s.reason);
}

async function main(): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    one(i);
    if (i % 100 === 99) await new Promise<void>((done) => setTimeout(done, 0));
  }
  console.log(rounds, fired, messages);
}

void main();
