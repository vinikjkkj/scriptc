// A tuple parameter that only hands its unknown elements on keeps the dynamic object: nothing is converted at the call, so a value
// that is no tuple is read as Node reads it, and a getter runs at each read of the element.
type Out = [unknown, number[]];

function first(out: Out): unknown {
  const a = out[0];
  return a;
}
function twice(out: Out): string {
  return String(out[0]) + String(out[0]);
}

let gets = 0;
const withGetter: any = {};
Object.defineProperty(withGetter, "0", { get: () => { gets++; return "g" + gets; } });
const values: any[] = [["ab", [1]], "xy", 7, {}, [], null, undefined, new Uint8Array([9, 8])];
for (const v of values) {
  try {
    console.log(first(v));
  } catch (e) {
    console.log((e as Error).constructor.name, (e as Error).message);
  }
}
console.log(first(withGetter), gets);
console.log(twice(withGetter), gets);

// Parameters that keep the tuple: the other element is read, or the tuple itself is returned.
function both(out: Out): number {
  return (out[0] as number[]).length + out[1].length;
}
function keeps(out: Out): Out {
  return out;
}
function handsOn(out: Out): number[] {
  return out[0] as number[];
}
function alsoTyped(out: Out): number[] {
  return out[0] as number[];
}
const pair: any = [[1, 2], [3]];
const typed: Out = [[4], [5]];
console.log(both(pair), keeps(pair)[1].length, handsOn(pair).join(), alsoTyped(pair).join(), alsoTyped(typed).join());
