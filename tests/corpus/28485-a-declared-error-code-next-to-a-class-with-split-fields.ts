// The shape of row 25394 with a `code` that stays in its own field: an error subclass next to an ordinary class with a numeric field.
import { inspect } from "node:util";

function asAny(x: unknown): any {
  return x;
}
// The stack frames differ by design; the property block is what is compared.
function props(e: unknown): string {
  const t = inspect(e).replace(/\n    at [^\n{]*/g, "").replace(/\s+/g, " ");
  return t.slice(t.indexOf("{"));
}
class StoreError extends Error {
  code: string | undefined;
  where: any;
  constructor(message: string, src: any) {
    super(message);
    this.code = "E_STORE";
    this.where = src.at;
  }
  describe(): any {
    return this.where + 1;
  }
}
class Plain {
  pos: any;
  constructor(src: any) {
    this.pos = src.at;
  }
  next(): any {
    return this.pos + 1;
  }
}
const e = new StoreError("boom", { at: 70000 });
const p = new Plain({ at: 70000 });
console.log(e.message, e.code, e.where, e.describe(), asAny(e).code, asAny(e).where);
console.log(p.pos, p.next(), asAny(p).pos, JSON.stringify(asAny(p)));
console.log(props(asAny(e)), JSON.stringify(asAny(e)), Object.keys(asAny(e)).join(","));
