// `code?: string`, assigned or left alone by the constructor.
import { inspect } from "node:util";

function asAny(x: unknown): any {
  return x;
}
// The stack frames differ by design; the property block is what is compared.
function props(e: unknown): string {
  const t = inspect(e).replace(/\n    at [^\n{]*/g, "").replace(/\s+/g, " ");
  return t.slice(t.indexOf("{"));
}
class Opt extends Error {
  code?: string;
  extra = 1;
  constructor(message: string, code?: string) {
    super(message);
    if (code !== undefined) this.code = code;
  }
}
const set = new Opt("m1", "E_SET");
const unset = new Opt("m2");
console.log(props(set));
console.log(props(unset));
console.log(props(asAny(set)));
console.log(props(asAny(unset)));
console.log(set.code, unset.code, asAny(set).code, asAny(unset).code);
