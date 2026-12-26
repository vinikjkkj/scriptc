// `await <non-promise>` evaluates its operand, hops one microtask and answers the operand. What nothing reads again is
// released before the hop; the operand itself, and what a later statement, a catch or a finally reads, stays.
type Row = { name: string; parts: string[] };

const order: string[] = [];
const make = (tag: string, n: number): Row => ({ name: `${tag}-${String(n)}`, parts: [`p${String(n)}`, `q${String(n)}`] });
const show = (row: Row): string => `${row.name}[${row.parts.join(",")}]`;

async function ofLocal(n: number): Promise<string> {
  const dead = make("dead", n);
  const note = show(dead);
  const subject = make(note, n);
  const got = await subject;
  return show(got);
}

async function ofFresh(n: number): Promise<string> {
  const dead = make("dead", n);
  const note = show(dead);
  const kept = make("kept", n);
  const got = await make(note, n);
  return `${show(got)} ${show(kept)}`;
}

async function ofUndefined(n: number): Promise<string> {
  const dead = make("dead", n);
  const note = show(dead);
  const kept = make(note, n);
  const got = await undefined;
  return `${String(got)} ${show(kept)}`;
}

async function inLoop(): Promise<string> {
  const lines: string[] = [];
  let carried = make("carried", 0);
  for (let i = 0; i < 4; i++) {
    const scratch = make("scratch", i);
    const label = show(scratch);
    const got = await make(label, i);
    lines.push(`${got.name} after ${carried.name}`);
    carried = got;
  }
  return lines.join(";");
}

async function inFinally(n: number, fail: boolean): Promise<string> {
  const dead = make("dead", n);
  const note = show(dead);
  const inCatch = make("catch", n);
  const last = make("finally", n);
  let out = "";
  try {
    const got = await make(note, n);
    if (fail) throw new Error(got.name);
    out = got.name;
  } catch (error) {
    out = `${(error as Error).message} ${show(inCatch)}`;
  } finally {
    await undefined;
    order.push(`end ${show(last)}`);
  }
  return out;
}

async function* numbers(n: number): AsyncGenerator<string> {
  for (let i = 0; i < n; i++) {
    const dead = make("dead", i);
    const note = show(dead);
    const kept = make("kept", i);
    const got = await make(note, i);
    yield `${got.name} ${kept.name}`;
  }
}

async function ofGenerator(): Promise<string> {
  const lines: string[] = [];
  for await (const line of numbers(3)) lines.push(line);
  // leaving early closes the generator while it is suspended at a yield
  for await (const line of numbers(5)) {
    lines.push(line);
    break;
  }
  return lines.join(";");
}

async function ticks(): Promise<void> {
  for (let i = 0; i < 6; i++) {
    order.push(`tick ${String(i)}`);
    await null;
  }
}

async function main(): Promise<void> {
  const clock = ticks();
  const results = await Promise.all([ofLocal(1), ofFresh(2), ofUndefined(3), inLoop(), inFinally(4, false), inFinally(5, true), ofGenerator()]);
  await clock;
  for (const line of results) console.log(line);
  console.log(order.join("|"));
}

void main();
