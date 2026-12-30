import { inspect } from "node:util";
Error.stackTraceLimit = 0;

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

function asAny(x: unknown): any {
  return x;
}
function viaAny(tag: string, e: any): void {
  console.log(tag, "any", e.code, typeof e.code, e["code"], "code" in e, Object.keys(e).join(","));
}
function viaUnknown(tag: string, e: unknown): void {
  if (e instanceof Error) {
    const x = e as NodeJS.ErrnoException;
    console.log(tag, "errno", x.code, typeof x.code, x.code === "28P01", "code" in e);
  }
}
function show(tag: string, e: Error): void {
  console.log(tag, inspect(e));
  console.log(tag, JSON.stringify(e));
}
function thrown(tag: string, e: Error): void {
  try {
    throw e;
  } catch (err) {
    viaUnknown(tag + " caught", err);
    const a = asAny(err);
    console.log(tag, "caught any", a.code);
  }
}

const u = new Union("m1", "28P01");
const uu = new Union("m2", undefined);
const o = new Optional("m3", "23505");
const ou = new Optional("m4");
const n = new Numbered("m5", 7);
const p = new Plain("m6");
console.log("class", u.code, uu.code, o.code, ou.code, n.code, p.code);
for (const [tag, e] of [["u", u], ["uu", uu], ["o", o], ["ou", ou], ["n", n], ["p", p]] as [string, Error][]) {
  show(tag, e);
  viaAny(tag, asAny(e));
  if (tag !== "n") viaUnknown(tag, e);
  if (tag !== "n") thrown(tag, e);
}
u.code = "changed";
console.log(u.code, asAny(u).code, (u as NodeJS.ErrnoException).code);
asAny(uu).code = "set-through-any";
console.log(uu.code, asAny(uu).code, (uu as NodeJS.ErrnoException).code);
