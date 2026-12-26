// `await x` on a promise that may be absent parks on the promise arm and hops one microtask on the absent arm. What neither
// arm reads again is released before either; what a later statement, a catch or a finally reads stays. `T | Promise<T>`
// rides along: its value arm also costs one microtask.
type Row = { name: string; parts: string[] };

const order: string[] = [];
const make = (tag: string, n: number): Row => ({ name: `${tag}-${String(n)}`, parts: [`p${String(n)}`, `q${String(n)}`] });

const fail = async (message: string): Promise<Row> => {
  throw new Error(message);
};

const source = (tag: string, n: number, arm: number): Promise<Row> | undefined => {
  if (arm === 0) return undefined;
  if (arm === 1) return Promise.resolve(make(tag, n));
  return fail(`${tag} rejected ${String(n)}`);
};

async function one(n: number, arm: number): Promise<string> {
  const dead = make("dead", n);
  const seed = `${dead.name}/${dead.parts.join(",")}`;
  const kept = make("kept", n);
  const inCatch = make("catch", n);
  const inFinally = make("finally", n);
  let out = "";
  try {
    const got = await source(seed, n, arm);
    out = `${got === undefined ? "absent" : got.name} ${kept.name}`;
  } catch (error) {
    out = `${(error as Error).message} ${inCatch.parts.join(",")}`;
  } finally {
    order.push(`end ${String(n)} ${inFinally.name}`);
  }
  return out;
}

async function loop(arm: number): Promise<string> {
  const lines: string[] = [];
  let carried = make("carried", 0);
  for (let i = 0; i < 4; i++) {
    const scratch = make("scratch", i);
    const label = scratch.parts.join("+");
    try {
      const got = await source(label, i, i === 2 ? 2 : arm);
      lines.push(`${got === undefined ? "absent" : got.name} after ${carried.name}`);
      carried = got ?? carried;
    } catch (error) {
      lines.push(`${(error as Error).message} holding ${carried.name}`);
    }
  }
  return lines.join(";");
}

async function maybe(n: number): Promise<string> {
  const before = make("before", n);
  const text = before.name.toUpperCase();
  const after = make("after", n);
  const pick: Promise<string> | null | undefined = n === 0 ? undefined : n === 1 ? null : Promise.resolve(text);
  const got = await pick;
  const plain: string | Promise<string> = n === 1 ? after.name : Promise.resolve(before.name);
  return `${got ?? String(got)} ${await plain} ${after.name}`;
}

async function ticks(): Promise<void> {
  for (let i = 0; i < 6; i++) {
    order.push(`tick ${String(i)}`);
    await null;
  }
}

async function main(): Promise<void> {
  const clock = ticks();
  const results = await Promise.all([one(1, 0), one(2, 1), one(3, 2), loop(0), loop(1), maybe(0), maybe(1), maybe(2)]);
  await clock;
  for (const line of results) console.log(line);
  console.log(order.join("|"));
}

void main();
