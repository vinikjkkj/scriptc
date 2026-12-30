import { inspect } from "node:util";
class Numbered extends Error {
  code: number;
  other = "o";
  constructor(message: string, code: number) {
    super(message);
    this.code = code;
  }
}

function asAny(x: unknown): any {
  return x;
}
function props(s: string): string {
  const t = s.replace(/\n    at [^\n{]*/g, "").replace(/\s+/g, " ");
  return t.slice(t.indexOf("{"));
}
const e = new Numbered("m5", 7);
console.log("typed", props(inspect(e)));
console.log("any", props(inspect(asAny(e))));
