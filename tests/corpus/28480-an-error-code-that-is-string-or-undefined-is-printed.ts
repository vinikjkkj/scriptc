// A subclass of Error declaring `code: string | undefined` (pg-protocol's DatabaseError) keeps it in its own field, and prints it in declaration order.
import { inspect } from "node:util";

function asAny(x: unknown): any {
  return x;
}
// The stack frames differ by design; the property block is what is compared.
function props(e: unknown): string {
  const t = inspect(e).replace(/\n    at [^\n{]*/g, "").replace(/\s+/g, " ");
  return t.slice(t.indexOf("{"));
}
class Db extends Error {
  severity: string | undefined;
  code: string | undefined;
  detail: string | undefined;
  constructor(message: string, code: string | undefined) {
    super(message);
    this.severity = "FATAL";
    this.code = code;
  }
}
const set = new Db("m1", "28P01");
const unset = new Db("m2", undefined);
console.log(props(set));
console.log(props(unset));
console.log(props(asAny(set)));
console.log(props(asAny(unset)));
set.code = "23505";
console.log(props(set), set.code, asAny(set).code, (set as NodeJS.ErrnoException).code);
