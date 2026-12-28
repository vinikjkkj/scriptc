// A sunk closure (ir/sink-closure.ts) over each kind of capture, called zero, one and several times, and throwing: the flat copy owns what
// it is handed and hands out only what it retained. tests/harness/sink-closure-reach.test.ts checks that the flat copies are emitted.
import { strings, records, values, throwing, held } from "./lib.js";

interface Field {
  type: string;
  length: number;
  text: () => string;
}
type Cast = (field: Field, next: () => unknown) => unknown;

// Not at all, or once.
const skip: Cast = (field, next) => {
  if (field.length % 3 === 0) return "skip " + String(field.length);
  return next();
};
// Three times.
const thrice: Cast = (field, next) => {
  const at = field.length;
  const a = next();
  const b = next();
  const c = next();
  return [at, a, b, c];
};
// As often as the field says, zero included.
const counted: Cast = (field, next) => {
  const times = field.length % 4;
  const got: unknown[] = [];
  for (let k = 0; k < times; k++) got.push(next());
  return got;
};

const casts: [string, Cast][] = [["skip", skip], ["thrice", thrice], ["counted", counted]];
const makers: [string, (trace: string[], cast: any, n: number) => unknown[]][] = [["strings", strings], ["records", records], ["values", values], ["throwing", throwing]];

for (let round = 0; round < 3; round++) {
  for (const [maker, make] of makers) {
    for (const [name, cast] of casts) {
      const trace: string[] = [];
      console.log(maker, name, JSON.stringify(make(trace, cast, 9)));
      console.log("  trace", trace.join(";"));
    }
  }
}
console.log("held", JSON.stringify(held()));
