// The sync arm over promises: each value awaited, a rejection closes the iterator once.
type Source = () => AsyncIterable<number> | Iterable<Promise<number>>;

const log: string[] = [];

function note(s: string): void {
  log.push(s);
}

function ticker(turns: number): void {
  let p: Promise<void> = Promise.resolve();
  for (let i = 0; i < turns; i++) {
    const t = i;
    p = p.then(() => note("t" + t));
  }
}

function later(n: number, turns: number): Promise<number> {
  let p: Promise<number> = Promise.resolve(n);
  for (let i = 0; i < turns; i++) p = p.then((v) => v);
  return p;
}

function* values(): Generator<Promise<number>> {
  try {
    note("first");
    yield later(1, 3);
    note("second");
    yield Promise.resolve(2);
    note("third");
    yield Promise.reject(new Error("rejected value"));
    note("unreached");
  } finally {
    note("values finally");
  }
}

async function* asy(): AsyncGenerator<number> {
  yield 7;
  yield await later(8, 2);
}

const sources: [string, Source][] = [
  ["list", () => [later(1, 4), Promise.resolve(2), later(3, 1)]],
  ["gen", values],
  ["asy", asy],
];

async function run(source: Source, stop: number): Promise<string> {
  ticker(20);
  try {
    for await (const x of source()) {
      note("got " + x);
      if (x === stop) break;
    }
  } catch (e) {
    return "caught " + (e as Error).message;
  }
  return "done";
}

async function main(): Promise<void> {
  for (const [name, source] of sources) {
    for (const stop of [0, 1, 2]) {
      note("== " + name + " " + stop);
      note(await run(source, stop));
      for (let i = 0; i < 30; i++) await null;
      console.log(log.join(";"));
      log.length = 0;
    }
  }
}

main();
