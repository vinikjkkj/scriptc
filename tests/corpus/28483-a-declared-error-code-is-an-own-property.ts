// `in`, Object.hasOwn and hasOwnProperty over a declared `code` field, through the class type, the Error type and `any`.
class Db extends Error {
  code: string | undefined;
  constructor(code: string | undefined) {
    super("m");
    this.code = code;
  }
}
class Bare extends Error {}
function asAny(x: unknown): any {
  return x;
}
const all: Error[] = [new Db("28P01"), new Db(undefined), new Bare("b")];
for (const e of all) console.log("in" , "code" in e, "code" in asAny(e));
for (const e of all) console.log("hasOwn", Object.hasOwn(e, "code"), Object.hasOwn(asAny(e), "code"));
for (const e of all) console.log("hasOwnProperty", asAny(e).hasOwnProperty("code"));
const d = new Db("x");
console.log("class", "code" in d, Object.hasOwn(d, "code"), d.hasOwnProperty("code"));
try {
  throw d;
} catch (err) {
  if (err instanceof Error) console.log("caught", "code" in err);
}
