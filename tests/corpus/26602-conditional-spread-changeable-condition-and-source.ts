// A conditional spread of several properties whose condition reads mutable state, and one whose arm is a computed record.
interface Pending {
  id: number | null;
  cipher: string | null;
}

interface Payload {
  key: string;
  kyberId?: number;
  kyberText?: string;
}

interface Extras {
  put?: (n: number) => number;
  get?: () => number;
}

interface Store extends Extras {
  base: () => string;
}

const trace: string[] = [];

function note(label: string): string {
  trace.push(label);
  return label;
}

function num(value: number, label: string): number {
  trace.push(label);
  return value;
}

function payload(pending: Pending): Payload {
  return {
    key: note("key"),
    ...(typeof pending.id === "number" ? { kyberId: num(pending.id, "id"), kyberText: pending.cipher ?? undefined } : {}),
  };
}

function isReady(flag: { on: boolean }): boolean {
  trace.push("ready?");
  return flag.on;
}

let stored = 10;

function extras(): Required<Extras> {
  trace.push("extras");
  return {
    put: (n) => {
      stored += n;
      return stored;
    },
    get: () => stored,
  };
}

function wrap(flag: { on: boolean }): Store {
  return {
    ...(isReady(flag) ? extras() : {}),
    base: () => note("base"),
  };
}

function later(flag: { on: boolean }): Store {
  return {
    base: () => "later",
    ...(isReady(flag) ? {} : extras()),
  };
}

const withId: Pending = { id: 7, cipher: "c" };
const withoutId: Pending = { id: null, cipher: "d" };
for (const p of [withId, withoutId]) {
  const out = payload(p);
  console.log(out.key, out.kyberId, out.kyberText, "kyberId" in out, JSON.stringify(out));
}

for (const on of [true, false]) {
  const store = wrap({ on });
  console.log(on, typeof store.put, typeof store.get, store.base());
  const put = store.put;
  const get = store.get;
  if (put && get) console.log(put(5), get());
  const other = later({ on });
  console.log(on, typeof other.put, other.base());
}
console.log(trace.join(","));
