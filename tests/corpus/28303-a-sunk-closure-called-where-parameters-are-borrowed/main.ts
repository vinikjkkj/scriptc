// A closure the callback only calls is not made (the site passes its captures), and the functions on that path borrow the parameters they
// never write. Both act on the same call here: the captured values reach the closure's body and two plain functions without a count of their
// own, and the site reads them again after the call.
import { cells, lastUse } from "./lib.js";

interface Field {
  type: string;
  length: number;
  text: () => string;
}
type Cast = (field: Field, next: () => unknown) => unknown;

function join(a: string, b: string): string {
  return a + "|" + b;
}
function same(a: string): string {
  return a;
}

const kept: string[] = [];
const cast: Cast = (field, next) => {
  if (field.type === "BLOB") return "blob " + field.text();
  const got = String(next());
  const again = same(got);
  kept.push(again);
  return join(got, field.type) + join(got, again);
};

for (let round = 0; round < 3; round++) {
  console.log(cells(cast, 9).join(" ; "));
  console.log(lastUse(cast, 9).join(" ; "));
}
console.log(kept.length, kept.slice(-3).join(" "));
