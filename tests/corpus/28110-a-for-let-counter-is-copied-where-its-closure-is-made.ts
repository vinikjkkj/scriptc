// A closure over a `for (let i ...)` counter. Where nothing writes that iteration's binding afterwards the counter is copied where the closure is
// made (ir/loop-capture-copy.ts); every other shape keeps the shared cell. The output is the same either way.

const use = (f: () => number): number => f();

// The shape the pass is for: closure in an arm of the body, called at once.
let sum = 0;
for (let i = 0; i < 6; i++) {
  if (i % 2 === 0) {
    const next = () => i * 10;
    sum += use(next);
  } else {
    sum += i;
  }
}
console.log("arm", sum);

// Written after the closure is made: the closure sees the write.
const after: string[] = [];
for (let i = 0; i < 6; i++) {
  const f = () => i;
  const a = f();
  i++;
  after.push(`${a}:${f()}`);
}
console.log("write-after", after.join(" "));

// Written in a nested statement after the closure is made.
const cond: string[] = [];
for (let i = 0; i < 6; i++) {
  if (i < 100) {
    const f = () => i;
    if (i === 2) i += 2;
    cond.push(`${f()}`);
  }
}
console.log("write-in-if", cond.join(" "));

// Written BEFORE the closure is made: the copy is taken after the write.
const before: Array<() => number> = [];
for (let i = 0; i < 8; i++) {
  i++;
  before.push(() => i);
}
console.log("write-before", before.map((f) => f()).join(" "), before.length);

// The closure and a write in one statement.
const same: number[] = [];
const keep = (n: number, f: () => number): void => void same.push(n, f());
for (let i = 0; i < 6; i++) {
  keep(i++, () => i);
}
console.log("same-statement", same.join(" "));

// Made in the loop head and in the update.
const head: Array<() => number> = [];
const note = (f: () => number): boolean => {
  head.push(f);
  return true;
};
for (let i = 0; i < 3 && note(() => i); i++) {}
console.log("in-cond", head.map((f) => f()).join(" "));
head.length = 0;
for (let i = 0; i < 3; note(() => i), i++) {}
console.log("in-update", head.map((f) => f()).join(" "));
head.length = 0;
for (let i = 0, f = () => i; i < 3; i++) {
  head.push(f);
}
console.log("in-init", head.map((f) => f()).join(" "));

// continue and labelled continue, closures called after the loop ended.
const kept: Array<() => number> = [];
for (let i = 0; i < 8; i++) {
  if (i === 1) continue;
  if (i % 3 === 0) {
    kept.push(() => i);
    continue;
  }
  kept.push(() => -i);
}
console.log("continue", kept.map((f) => f()).join(" "));

const labelled: Array<() => number> = [];
outer: for (let i = 0; i < 5; i++) {
  for (let j = 0; j < 5; j++) {
    if (j === 2) continue outer;
    labelled.push(() => i * 100 + j);
  }
}
console.log("labelled", labelled.map((f) => f()).join(" "));

// Two closures of one iteration.
const pairs: Array<[() => number, () => number]> = [];
for (let i = 0; i < 4; i++) {
  const a = () => i;
  const b = () => i + 1;
  pairs.push([a, b]);
}
console.log("two", pairs.map(([a, b]) => `${a()}/${b()}`).join(" "));

// An inner loop closes over the outer counter, then the outer body writes it.
const nested: Array<() => number> = [];
for (let i = 0; i < 6; i++) {
  for (let j = 0; j < 2; j++) {
    nested.push(() => i * 10 + j);
  }
  i++;
}
console.log("nested-write", nested.map((f) => f()).join(" "));
const nestedRead: Array<() => number> = [];
for (let i = 0; i < 3; i++) {
  for (let j = 0; j < 2; j++) {
    nestedRead.push(() => i * 10 + j);
  }
}
console.log("nested-read", nestedRead.map((f) => f()).join(" "));

// The closure writes the counter, directly and through a second closure.
const inside: number[] = [];
for (let i = 0; i < 9; i++) {
  const bump = () => {
    i++;
  };
  bump();
  inside.push(i);
}
console.log("closure-writes", inside.join(" "));
const deep: number[] = [];
for (let i = 0; i < 9; i++) {
  const outerF = () => () => (i += 2);
  outerF()();
  deep.push(i);
}
console.log("forwarded-writes", deep.join(" "));

// The condition writes the binding before any closure of that iteration exists.
const inCondWrite: Array<() => number> = [];
for (let i = 0; i++ < 4; ) {
  inCondWrite.push(() => i);
}
console.log("cond-writes", inCondWrite.map((f) => f()).join(" "));

// A string counter.
const words: Array<() => string> = [];
for (let s = "a"; s.length < 4; s += "x") {
  words.push(() => s);
}
console.log("string", words.map((f) => f()).join(" "));

// Captured by an async body.
async function run(): Promise<void> {
  const pending: Array<Promise<number>> = [];
  for (let i = 0; i < 4; i++) {
    pending.push(
      (async () => {
        await null;
        return i * 2;
      })(),
    );
  }
  console.log("async", (await Promise.all(pending)).join(" "));
  const out: number[] = [];
  for (let i = 0; i < 3; i++) {
    const later = async (): Promise<number> => i;
    await null;
    out.push(await later());
  }
  console.log("async-owner", out.join(" "));
}
void run();
