/* eslint-disable @typescript-eslint/no-explicit-any -- the point is one error seen as a dynamic value and as an Error */
// One error object stays one object across every crossing between typed and dynamic code, whichever side is the only holder.
import { EventEmitter } from "node:events";

class Coded extends Error {
  attempts = 1;
}

const asAny = (v: unknown): any => v;
const same = (a: unknown, b: unknown): boolean => Object.is(a, b);

function caught(f: () => void): any {
  try {
    f();
  } catch (e) {
    return e;
  }
  return undefined;
}

function rethrow(): void {
  const e = new Error("again");
  const first: any = e;
  const second: any = caught(() => {
    throw first;
  });
  const third: any = caught(() => {
    throw second;
  });
  console.log(same(first, second), same(second, third), same(third, e), third instanceof Error, third.message);
}

let typedHeld: Error;
function mark(d: any): void {
  d.retries = 3;
}
function typedOnly(): void {
  typedHeld = new Error("kept");
  mark(asAny(typedHeld));
  const again = asAny(typedHeld);
  console.log(again.retries, again.message, same(again, typedHeld));
}

let dynHeld: any;
function dynOnly(): void {
  {
    const e = new TypeError("only dynamic");
    dynHeld = e;
  }
  const back: any = caught(() => {
    throw dynHeld;
  });
  console.log(same(back, dynHeld), back instanceof TypeError, back.name, back.message);
}

async function rejected(): Promise<void> {
  const e = new Error("rejected");
  const seen: any = await Promise.reject(e).catch((r: any) => r);
  console.log(same(seen, e), seen.message);
}

function emitted(): void {
  const em = new EventEmitter();
  const e = new Error("emitted");
  em.on("error", (got: any) => console.log("event", same(got, e), got.message));
  em.emit("error", e);
}

function causes(): void {
  const inner = new Error("inner");
  const outer = new Error("outer", { cause: inner });
  const o = asAny(outer);
  console.log(same(o.cause, inner), o.cause.message);
}

function subclass(): void {
  const e = new Coded("coded");
  const d = asAny(e);
  const back: any = caught(() => {
    throw d;
  });
  const keys = new Map<any, string>();
  keys.set(d, "map");
  const weak = new WeakMap<object, string>();
  weak.set(d, "weak");
  const set = new Set<any>();
  set.add(d);
  d.extra = "kept";
  const other: any = e;
  console.log(same(d, back), back instanceof Coded, back.attempts, keys.get(other), weak.get(other), set.has(back), other.extra);
}

const SHARED = new Error("static");
function thrownOften(): void {
  let hits = 0;
  let marks = 0;
  for (let i = 0; i < 2000; i++) {
    const got: any = caught(() => {
      throw SHARED;
    });
    if (same(got, SHARED)) hits++;
    got.count = (got.count ?? 0) + 1;
    marks = got.count;
  }
  console.log(hits, marks);
}

function selfAndTyped(): void {
  const holder: { last: Error | undefined } = { last: undefined };
  let sum = 0;
  for (let i = 0; i < 300; i++) {
    const e = new Error("ring" + i);
    const d = asAny(e);
    d.self = d;
    d.request = { holder, i };
    holder.last = e;
    const back: any = holder.last;
    if (same(back, d) && same(back.self, d) && back.request.i === i) sum++;
  }
  console.log(sum, holder.last?.message);
}

rethrow();
typedOnly();
dynOnly();
emitted();
causes();
subclass();
thrownOften();
selfAndTyped();
void rejected();
