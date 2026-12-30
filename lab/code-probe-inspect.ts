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
class Optional extends Error {
  code?: string;
  extra = 1;
  constructor(message: string, code?: string) {
    super(message);
    if (code !== undefined) this.code = code;
  }
}
class Numbered extends Error {
  code: number;
  other = "o";
  constructor(message: string, code: number) {
    super(message);
    this.code = code;
  }
}
class Plain extends Error {
  code: string;
  other = "p";
  constructor(message: string) {
    super(message);
    this.code = "E_PLAIN";
  }
}

const u = new Union("m1", "28P01");
const uu = new Union("m2", undefined);
const o = new Optional("m3", "23505");
const ou = new Optional("m4");
const p = new Plain("m6");
const all: [string, Error][] = [["u", u], ["uu", uu], ["o", o], ["ou", ou], ["p", p]];
const n = new Numbered("m5", 7);
for (const [tag, e] of [...all, ["n", n] as [string, Error]]) {
  const s = inspect(e).replace(/\n    at .*/g, "");
  console.log(tag, s.slice(s.indexOf("{")));
}
