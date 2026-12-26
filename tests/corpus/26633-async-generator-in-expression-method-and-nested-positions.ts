// Async generators written as an object method, a function expression and a nested declaration that captures the
// enclosing frame: values, order against microtasks, finally on an early break, a mid-stream throw, and a
// Readable.from over a nested one.
import { Readable } from "node:stream";

const bag = {
  base: 10,
  async *chunks(n: number): AsyncGenerator<number, void, void> {
    for (let i = 0; i < n; i++) {
      await Promise.resolve();
      yield i + 1;
    }
  },
};

const expr = async function* (label: string): AsyncGenerator<string, void, void> {
  try {
    yield label + "a";
    yield label + "b";
    yield label + "c";
  } finally {
    console.log("closed", label);
  }
};

async function outer(start: number): Promise<void> {
  let step = 1;
  const seen: number[] = [];
  async function* nested(): AsyncGenerator<number, void, void> {
    for (let v = start; v < start + 3; v += step) {
      seen.push(v);
      yield v;
    }
    step = 2;
  }
  for await (const v of nested()) console.log("nested", v);
  for await (const v of nested()) console.log("again", v);
  console.log(seen.join(","), step);
}

function make(tag: number): Readable {
  async function* rows(): AsyncGenerator<Uint8Array, void, void> {
    yield new Uint8Array([tag]);
    yield new Uint8Array([tag, tag + 1]);
  }
  return Readable.from(rows());
}

async function failing(): Promise<void> {
  const limit = 2;
  const broken = async function* (): AsyncGenerator<number, void, void> {
    for (let i = 0; ; i++) {
      if (i === limit) throw new Error("boom at " + i);
      yield i;
    }
  };
  try {
    for await (const v of broken()) console.log("broken", v);
  } catch (error) {
    console.log((error as Error).message);
  }
  const g = broken();
  console.log((await g.next()).value, (await g.next()).value);
  console.log((await g.return()).done, (await g.next()).done);
}

async function main(): Promise<void> {
  Promise.resolve()
    .then(() => console.log("tick 1"))
    .then(() => console.log("tick 2"))
    .then(() => console.log("tick 3"));
  for await (const v of bag.chunks(3)) console.log("bag", v, bag.base);
  for await (const s of expr("x")) {
    console.log(s);
    if (s === "xb") break;
  }
  for await (const s of expr("y")) console.log(s);
  await outer(5);
  for await (const chunk of make(7)) console.log("chunk", (chunk as Uint8Array).join("."));
  await failing();
}
void main();
