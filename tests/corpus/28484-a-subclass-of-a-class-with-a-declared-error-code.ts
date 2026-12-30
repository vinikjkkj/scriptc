// The base declares `code`; a subclass adds nothing. The base-typed print still lists it, and a string-coded class still prints from the slot.
import { inspect } from "node:util";

function asAny(x: unknown): any {
  return x;
}
// The stack frames differ by design; the property block is what is compared.
function props(e: unknown): string {
  const t = inspect(e).replace(/\n    at [^\n{]*/g, "").replace(/\s+/g, " ");
  return t.slice(t.indexOf("{"));
}
class Base extends Error {
  code: string | undefined;
  constructor(code: string) {
    super("m");
    this.code = code;
  }
}
class Derived extends Base {}
class Str extends Error {
  code: string;
  other = "p";
  constructor() {
    super("s");
    this.code = "E_STR";
  }
}
const list: Base[] = [new Base("A"), new Derived("B")];
for (const e of list) console.log(props(e), props(asAny(e)), e.code);
console.log(props(new Str()), props(asAny(new Str())));
