type Full = { id: string; n: number };
function build(): Record<string, Full> {
  return { k: { id: "a", n: 1 } };
}
function list(): Full[] {
  return [{ id: "b", n: 2 }];
}
const src = build();
const dst: Record<string, { id: string }> = src;
dst["k"]!.id = "z";
console.log(src["k"]!.id, dst["k"]!.id, JSON.stringify(dst));
const l = list();
const open: { id: string; [k: string]: unknown }[] = l;
open[0]!.id = "y";
console.log(l[0]!.id, open[0]!.id, open[0]!["n"], JSON.stringify(open));
