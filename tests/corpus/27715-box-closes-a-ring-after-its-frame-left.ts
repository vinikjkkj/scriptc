/* eslint-disable @typescript-eslint/no-explicit-any -- the untyped captured variable is what the row is about */
// Captured untyped variables that hold a number when a reference is dropped and close a ring afterwards, and ones whose
// frame's own drop is the last reference from outside the ring. Every ring must be collected.
const pending: (() => void)[] = [];
const later = (i: number): void => {
  let slot: any = i;
  const close = (): void => {
    if (typeof slot === "number") slot = { again: close, n: slot };
  };
  pending.push(close);
};
const held = (i: number): number => {
  let self: any = i;
  self = { back: (): any => self, n: i };
  return self.n as number;
};
const twice = (i: number): void => {
  let cell: any = "";
  const fill = (): void => {
    cell = i % 2 === 0 ? [fill] : { fill };
  };
  const empty = (): void => {
    if (cell !== i) cell = i;
  };
  pending.push(fill, empty, fill);
};
let total = 0;
for (let r = 0; r < 5; r++) {
  for (let i = 0; i < 2000; i++) {
    later(i);
    total += held(i);
    twice(i);
  }
  for (const f of pending) f();
  pending.length = 0;
}
console.log("done", total, pending.length);
