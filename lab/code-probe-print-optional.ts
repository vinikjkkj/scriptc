import { inspect } from "node:util";
class Optional extends Error {
  code?: string;
  extra = 1;
  constructor(message: string, code?: string) {
    super(message);
    if (code !== undefined) this.code = code;
  }
}

function asAny(x: unknown): any {
  return x;
}
function props(s: string): string {
  const t = s.replace(/\n    at [^\n{]*/g, "").replace(/\s+/g, " ");
  return t.slice(t.indexOf("{"));
}
const e = new Optional("m3", "23505");
console.log("typed", props(inspect(e)));
console.log("any", props(inspect(asAny(e))));
