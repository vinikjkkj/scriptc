interface Row { a?: string; b?: number; c?: string }
function asRow(x: any): Row { return x; }
function ask(tag: string, v: Row): void {
  console.log(tag, "in", "c" in v, "a" in v);
  console.log(tag, "own", Object.hasOwn(v, "c"), Object.hasOwn(v, "a"));
  console.log(tag, "keys", Object.keys(v).join("|"));
  console.log(tag, "spread", JSON.stringify({ ...v }), v.c);
  console.log(tag, "json", JSON.stringify(v));
}
class Box {
  a = "x";
  b = 1;
  c?: string;
}
const inst = new Box();
const one = asRow(inst);
const two = asRow(inst);
one.c = "w1";
ask("two", two);
two.a = "w2";
ask("one", one);
console.log(inst.a, inst.c);
