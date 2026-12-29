// Corpus 28315: asking which arm wrote a key runs the condition once, also where it can change between two reads.
interface Item { id: string; a?: boolean | undefined; b?: number | undefined }
let calls = 0;
function next(): boolean {
  calls += 1;
  return calls % 2 === 1;
}
function show(d: Item): void {
  console.log(calls, Object.keys(d).join(","), "a" in d, "b" in d, JSON.stringify(d));
}
show({ id: "x", ...(next() ? { a: undefined } : {}) });
show({ id: "x", ...(next() ? { a: undefined } : {}) });
show({ id: "x", ...(next() ? { a: undefined, b: 1 } : {}) });
const state = { on: true };
show({ id: "x", ...(state.on ? { a: undefined } : {}) });
let flag = true;
const item: Item = { id: "x", ...(flag ? { b: undefined } : {}) };
flag = false;
show(item);
