// A statically typed Map or Set handed to an untyped receiver keeps its own slot types: a probe of another type is a miss.
function has(x: any, k: any): unknown {
  return x.has(k);
}
function get(x: any, k: any): unknown {
  return x.get(k);
}

const words = new Set<string>(["a", "b"]);
const numbers = new Set<number>([1, NaN, -0]);
const table = new Map<string, number>([["a", 1], ["z", -0]]);
const byNumber = new Map<number, string>([[NaN, "nan"], [0, "zero"]]);

for (const k of ["a", "z", "q", 1, NaN, 0, -0, null, undefined, true] as unknown[]) {
  const name = Object.is(k, -0) ? "-0" : String(k);
  console.log(name, has(words, k), has(numbers, k), has(table, k), get(table, k), has(byNumber, k), get(byNumber, k));
}
console.log(Object.is(get(table, "z"), -0));
words.add("c");
table.set("c", 3);
console.log(has(words, "c"), get(table, "c"));
