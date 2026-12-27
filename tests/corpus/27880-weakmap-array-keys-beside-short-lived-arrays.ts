// Arrays used as WeakMap keys, created and dropped in a loop beside many short-lived arrays that are never keys and take the same
// freed storage. Every fresh key must read as absent (an entry that outlived its key would answer for a stranger), a key that stays alive keeps
// its value, and under the RC audit no value of a dead key may still be live at exit. The short-lived arrays carry no mark of their own: an array
// born with the key mark left over from the storage it was given would call the death hook for nothing.

class Item {
  readonly n: number;
  constructor(n: number) {
    this.n = n;
  }
}

const byNumbers = new WeakMap<number[], Uint8Array>();
const byItems = new WeakMap<Item[], Uint8Array>();
const byObject = new WeakMap<object, Uint8Array>();
const byStrings = new WeakMap<string[], Uint8Array>();

let strangers = 0;
let hits = 0;
let sum = 0;

function value(i: number): Uint8Array {
  const v = new Uint8Array(64);
  v[0] = i & 0xff;
  return v;
}

function numberKey(i: number): void {
  const k = [i, i + 1, i + 2];
  if (byNumbers.has(k)) strangers++;
  byNumbers.set(k, value(i));
  const got = byNumbers.get(k);
  if (got !== undefined && got[0] === (i & 0xff)) hits++;
}

function itemKey(i: number): void {
  const k = [new Item(i)];
  if (byItems.has(k)) strangers++;
  byItems.set(k, value(i));
  const got = byItems.get(k);
  if (got !== undefined && got[0] === (i & 0xff)) hits++;
}

function objectKey(i: number): void {
  const k = [i];
  const o: object = k;
  if (byObject.has(o)) strangers++;
  byObject.set(o, value(i));
  if (byObject.has(o)) hits++;
}

function stringKey(i: number): void {
  const k = ["k" + i];
  if (byStrings.has(k)) strangers++;
  byStrings.set(k, value(i));
  if (byStrings.has(k)) hits++;
}

function churn(i: number): void {
  for (let j = 0; j < 6; j++) {
    const a = [i, j, 1];
    const s = ["s", "t"];
    const t = [new Item(j)];
    sum += a[0]! + a[1]! + a[2]! + s.length + t[0]!.n;
    const fresh: number[] = [];
    fresh.push(j);
    if (byNumbers.has(fresh)) strangers++;
  }
}

const kept = [7, 8, 9];
byNumbers.set(kept, value(200));
const keptItems = [new Item(1)];
byItems.set(keptItems, value(201));

for (let i = 0; i < 3000; i++) {
  numberKey(i);
  churn(i);
  itemKey(i);
  churn(i);
  objectKey(i);
  churn(i);
  stringKey(i);
  churn(i);
}

console.log(strangers, hits, sum);
console.log(byNumbers.get(kept)?.[0], byItems.get(keptItems)?.[0]);
console.log(byNumbers.delete(kept), byNumbers.has(kept), byItems.has(keptItems));
