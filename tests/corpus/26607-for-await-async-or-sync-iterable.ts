// for await over AsyncIterable<T> | Iterable<T>: every arm, every exit, interleaved with a microtask ticker.
type Source = (n: number) => AsyncIterable<number> | Iterable<number>;

const log: string[] = [];

function note(s: string): void {
  log.push(s);
}

function ticker(label: string, turns: number): void {
  let p: Promise<void> = Promise.resolve();
  for (let i = 0; i < turns; i++) {
    const t = i;
    p = p.then(() => note(label + t));
  }
}

function* gen(n: number): Generator<number> {
  try {
    for (let i = 0; i < n; i++) {
      note("gen " + i);
      yield i;
    }
  } finally {
    note("gen finally");
  }
}

function* throwing(n: number): Generator<number> {
  try {
    yield n;
    throw new Error("sync next failed");
  } finally {
    note("throwing finally");
  }
}

async function* agen(n: number): AsyncGenerator<number> {
  try {
    for (let i = 0; i < n; i++) {
      note("agen " + i);
      yield i;
    }
  } finally {
    note("agen finally");
  }
}

async function* failing(n: number): AsyncGenerator<number> {
  yield n;
  throw new Error("async next failed");
}

const sources: [string, Source][] = [
  ["empty", () => []],
  ["array", (n) => [n, n + 1, n + 2]],
  ["gen", gen],
  ["agen", agen],
  ["throwing", throwing],
  ["failing", failing],
];

async function run(source: Source, mode: string): Promise<string> {
  ticker("t", 14);
  try {
    for await (const x of source(3)) {
      note("got " + x);
      if (mode === "break") break;
      if (mode === "return") return "returned " + x;
      if (mode === "throw") throw new Error("body " + x);
      if (mode === "continue") continue;
    }
  } catch (e) {
    return "caught " + (e as Error).message;
  } finally {
    note("outer finally");
  }
  return "done";
}

async function main(): Promise<void> {
  for (const [name, source] of sources) {
    for (const mode of ["all", "break", "return", "throw", "continue"]) {
      note("== " + name + " " + mode);
      note(await run(source, mode));
      for (let i = 0; i < 20; i++) await null;
      console.log(log.join(";"));
      log.length = 0;
    }
  }
}

main();
