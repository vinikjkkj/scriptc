// A class instance seen through a record type and then asked in ways that do not name the record's members: through an untyped
// value, and through a second record shape made from the first.
interface Row { text?: string | null; num?: number | null; sub?: { a: number } | null }
interface Narrow { text?: string | null; num?: number | null }

class Box {
  text: string | null = "hi";
  num: number | null = 2;
  sub: { a: number } | null = { a: 1 };
}

function asRow(x: any): Row { return x; }
function ask(x: any): void {
  console.log("keys", Object.keys(x).join("|"));
  console.log("json", JSON.stringify(x));
  console.log("spread", JSON.stringify({ ...x }));
  console.log("in", "text" in x, "zz" in x);
  console.log("own", Object.hasOwn(x, "num"), Object.hasOwn(x, "zz"));
}

const view = asRow(new Box());
ask(view);
const narrow: Narrow = view;
const more = { ...narrow, extra: 1 };
console.log("narrow", more.text, more.num, more.extra, Object.keys(more).sort().join("|"));
