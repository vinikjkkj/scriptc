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
const u = new Union("m1", "28P01");
const uu = new Union("m2", undefined);
const o = new Optional("m3", "23505");
const ou = new Optional("m4");
const p = new Plain("m6");
const all: [string, Error][] = [["u", u], ["uu", uu], ["o", o], ["ou", ou], ["p", p]];
const n = new Numbered("m5", 7);
console.log("class", u.code, uu.code, o.code, ou.code, p.code, n.code);
for (const [tag, e] of all) {
  const a = asAny(e);
  console.log(tag, "any", a.code, typeof a.code, a.code === "28P01");
  const x = e as NodeJS.ErrnoException;
  console.log(tag, "errno", x.code, typeof x.code, x.code === "28P01");
  try {
    throw e;
  } catch (err) {
    if (err instanceof Error) console.log(tag, "caught", (err as NodeJS.ErrnoException).code);
    console.log(tag, "caught any", asAny(err).code);
  }
}
console.log("n any", asAny(n).code);
u.code = "changed";
console.log(u.code, asAny(u).code, (u as NodeJS.ErrnoException).code);
asAny(uu).code = "set-through-any";
console.log(uu.code, asAny(uu).code, (uu as NodeJS.ErrnoException).code);
