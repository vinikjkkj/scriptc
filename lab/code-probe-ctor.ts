import { inspect } from "node:util";

function asAny(x: unknown): any {
  return x;
}
class Early extends Error {
  code: string;
  other = 1;
  constructor() {
    super("m");
    console.log(inspect(asAny(this)).replace(/\n    at [^\n{]*/g, "").replace(/\s+/g, " ").slice(-30), "code" in asAny(this));
    this.code = "E";
  }
}
console.log(new Early().code);
