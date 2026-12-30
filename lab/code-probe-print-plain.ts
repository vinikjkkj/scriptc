import { inspect } from "node:util";
class Plain extends Error {
  code: string;
  other = "p";
  constructor(message: string) {
    super(message);
    this.code = "E_PLAIN";
  }
}

function asAny(x: unknown): any {
  return x;
}
function props(s: string): string {
  const t = s.replace(/\n    at [^\n{]*/g, "").replace(/\s+/g, " ");
  return t.slice(t.indexOf("{"));
}
const e = new Plain("m6");
console.log("typed", props(inspect(e)));
console.log("any", props(inspect(asAny(e))));
