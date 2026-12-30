import { inspect } from "node:util";
class Union extends Error {
  public severity: string | undefined;
  public code: string | undefined;
  public detail: string | undefined;
  constructor(message: string, code: string | undefined) {
    super(message);
    this.severity = "FATAL";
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
const e = new Union("m1", "28P01");
console.log("typed", props(inspect(e)));
console.log("any", props(inspect(asAny(e))));
