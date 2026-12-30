// `code: number` cannot use the runtime's string slot: it is a field like any other.
import { inspect } from "node:util";

function asAny(x: unknown): any {
  return x;
}
// The stack frames differ by design; the property block is what is compared.
function props(e: unknown): string {
  const t = inspect(e).replace(/\n    at [^\n{]*/g, "").replace(/\s+/g, " ");
  return t.slice(t.indexOf("{"));
}
class Num extends Error {
  code: number;
  other = "o";
  constructor(message: string, code: number) {
    super(message);
    this.code = code;
  }
}
const e = new Num("m", 7);
console.log(props(e));
console.log(props(asAny(e)));
console.log(e.code, asAny(e).code);
