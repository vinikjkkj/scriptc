// `typeof` matching several union arms over an operand that is not a plain read: the operand runs once, in source order.
type Value = string | number | boolean | (() => number) | undefined;

let reads = 0;

function next(values: readonly Value[]): Value {
  const value = values[reads % values.length];
  reads += 1;
  console.log("read", reads);
  return value;
}

interface Store {
  readonly put: () => number;
  readonly get?: () => number;
  readonly name: string;
  readonly size: number;
}

const NAMES = ["put", "get", "name", "size"] as const;

function missingMethod(store: Store): number {
  let at = 0;
  for (let index = 0; index < NAMES.length; index += 1) {
    if (typeof store[NAMES[index]!] !== "function") {
      return at;
    }
    at += 1;
  }
  return -1;
}

const values: Value[] = ["a", 1, true, () => 2, undefined];

console.log(typeof next(values) === "string", typeof next(values) !== "string");
for (let i = 0; i < 5; i++) {
  const scalar = typeof next(values) === "string" || typeof next(values) === "number";
  console.log(i, scalar);
}
let turns = 0;
while (typeof next(values) !== "function" && turns < 7) turns += 1;
console.log(turns, reads);
console.log(typeof next([1, 2]) === "symbol", typeof next([1, 2]) !== "symbol", reads);
console.log(missingMethod({ put: () => 1, get: () => 2, name: "n", size: 3 }));
console.log(missingMethod({ put: () => 1, name: "n", size: 3 }));

// Optional methods of an interface, probed by name.
interface Pq {
  putKyber(records: readonly number[]): Promise<void>;
  getKyber(keyId: number): Promise<number | null>;
  getPqMigrated(): Promise<boolean>;
}

interface Pre extends Partial<Pq> {
  putPreKey(record: number): Promise<void>;
}

const PQ_METHODS: Record<keyof Pq, true> = { putKyber: true, getKyber: true, getPqMigrated: true };
const PQ_NAMES = Object.keys(PQ_METHODS) as readonly (keyof Pq)[];

function hasPq(store: Pre): store is Pre & Pq {
  for (let index = 0; index < PQ_NAMES.length; index += 1) {
    if (typeof store[PQ_NAMES[index]!] !== "function") {
      return false;
    }
  }
  return true;
}

class Full implements Pre {
  private readonly keys: number[] = [];
  async putPreKey(record: number): Promise<void> {
    this.keys.push(record);
  }
  async putKyber(records: readonly number[]): Promise<void> {
    this.keys.push(...records);
  }
  async getKyber(keyId: number): Promise<number | null> {
    return this.keys[keyId] ?? null;
  }
  async getPqMigrated(): Promise<boolean> {
    return this.keys.length > 0;
  }
}

class Classic implements Pre {
  async putPreKey(record: number): Promise<void> {
    console.log("classic", record);
  }
}

async function use(store: Pre): Promise<void> {
  if (!hasPq(store)) {
    await store.putPreKey(1);
    console.log("no pq");
    return;
  }
  await store.putKyber([4, 5]);
  console.log("pq", await store.getKyber(1), await store.getPqMigrated());
}

async function main(): Promise<void> {
  await use(new Full());
  await use(new Classic());
  await use({ putPreKey: async (r) => console.log("literal", r) });
}

main();
