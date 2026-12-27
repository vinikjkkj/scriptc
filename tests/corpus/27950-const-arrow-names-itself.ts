// A const bound to an arrow that names itself holds no reference to itself: nested callbacks take the running closure,
// and they keep it alive after the scope that declared the name has returned.
import { EventEmitter } from "node:events";

function sum(n: number): number {
  const down = (i: number): number => (i <= 0 ? 0 : i + down(i - 1));
  return down(n);
}

function identity(): void {
  const probe = (depth: number): boolean => {
    if (depth === 0) {
      const inner = (): boolean => probe === probe && typeof probe === "function";
      return inner();
    }
    return probe(depth - 1);
  };
  const seen = new Set<(n: number) => number>();
  const tag = (n: number): number => {
    const add = (): void => {
      seen.add(tag);
    };
    add();
    return n > 0 ? tag(n - 1) : seen.size * 10 + (seen.has(tag) ? 1 : 0);
  };
  console.log("identity", probe(2), probe.name, tag.name, tag(3));
  const bus = new EventEmitter();
  const once = (value: string): void => {
    const drop = (): void => {
      bus.removeListener("x", once);
    };
    console.log("event", value);
    drop();
  };
  bus.on("x", once);
  bus.emit("x", "first");
  bus.emit("x", "second");
  console.log("listeners", bus.listenerCount("x"));
}

function nested(tag: string, count: number): Promise<string> {
  const words: string[] = [];
  const step = (i: number): Promise<string> =>
    i >= count
      ? Promise.resolve(words.join(","))
      : Promise.resolve().then(() => {
          words.push(tag + String(i));
          return Promise.resolve().then(() => step(i + 1));
        });
  return step(0);
}

function outlives(label: string): void {
  let left = 3;
  const tick = (): void => {
    setTimeout(() => {
      queueMicrotask(() => {
        left -= 1;
        console.log("tick", label, left);
        if (left > 0) tick();
      });
    }, 1);
  };
  tick();
}

async function asyncBody(limit: number): Promise<number> {
  let total = 0;
  const walk = async (i: number): Promise<number> => {
    await null;
    total += i;
    if (i < limit) await walk(i + 1);
    const later = async (): Promise<typeof walk> => {
      await null;
      return walk;
    };
    const again = await later();
    if (again !== walk) return -1;
    return total;
  };
  return walk(0);
}

async function throwsInside(at: number): Promise<string> {
  const payload = ["kept", "while", "pending"];
  const run = async (i: number): Promise<string> => {
    await Promise.resolve().then(() => null);
    if (i === at) throw new Error("stop at " + String(i) + " " + payload.join("-"));
    return Promise.resolve().then(() => run(i + 1));
  };
  try {
    return await run(0);
  } catch (e) {
    return e instanceof Error ? e.message : "other";
  }
}

function generators(): void {
  const items = [1, 2, 3];
  const gen = function* (i: number): Generator<number, void, undefined> {
    if (i >= items.length) return;
    yield items[i]!;
    const rest = (): Generator<number, void, undefined> => gen(i + 1);
    yield* rest();
  };
  const out: number[] = [];
  for (const v of gen(0)) out.push(v);
  console.log("generator", out.join(" "));
}

interface Holder {
  name: string;
  again: ((n: number) => string) | null;
}

function trueCycle(i: number): string {
  const holder: Holder = { name: "h" + String(i), again: null };
  const visit = (n: number): string => (n === 0 ? holder.name : visit(n - 1));
  holder.again = visit;
  return holder.again(2);
}

function perIteration(n: number): number {
  const later: (() => number)[] = [];
  for (let k = 0; k < n; k++) {
    const own = [k];
    const count = (i: number): number => {
      const next = (): number => count(i - 1);
      return i === 0 ? own[0]! : next();
    };
    later.push(() => count(2));
  }
  let total = 0;
  for (const f of later) total += f();
  return total;
}

class Walker {
  private readonly parts: string[] = ["a", "b", "c"];
  private seen = 0;
  walk(): string {
    const at = (i: number): string => {
      if (i >= this.parts.length) return "";
      this.seen += 1;
      const tail = (): string => at(i + 1);
      return this.parts[i]! + tail();
    };
    return at(0) + String(this.seen);
  }
  delayed(): Promise<string> {
    const at = (i: number): Promise<string> =>
      i >= this.parts.length ? Promise.resolve("") : Promise.resolve().then(() => at(i + 1).then((t) => this.parts[i]! + t));
    return at(0);
  }
}

function sibling(): number {
  const even = (n: number): boolean => (n === 0 ? true : odd(n - 1));
  const odd = (n: number): boolean => (n === 0 ? false : even(n - 1));
  const twice = (n: number): number => (n <= 0 ? 0 : 2 + twice(n - 1));
  const useTwice = (): number => twice(4);
  return (even(10) ? 1 : 0) + useTwice() + twice(1);
}

function early(): string {
  const call = (): string => late(1);
  let first = "ran";
  try {
    call();
  } catch (e) {
    first = e instanceof ReferenceError ? e.message : "other";
  }
  const late = (n: number): string => {
    const again = (): string => late(n - 1);
    return n === 0 ? "ok" : again();
  };
  return first + " / " + call();
}

async function main(): Promise<void> {
  console.log("early", early());
  console.log("sum", sum(10));
  identity();
  console.log("nested", await nested("w", 4));
  console.log("async", await asyncBody(4));
  console.log("throw", await throwsInside(3));
  generators();
  let text = "";
  for (let i = 0; i < 2000; i++) text = trueCycle(i);
  console.log("cycle", text);
  console.log("loop", perIteration(50));
  const w = new Walker();
  console.log("method", w.walk(), await w.delayed());
  console.log("sibling", sibling());
  let many = "";
  for (let i = 0; i < 2000; i++) many = await nested("m", 2);
  console.log("many", many);
  outlives("a");
}

void main();
