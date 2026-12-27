// Array elements that are unions of records, lifted arm by arm.
type Full = { kind: "a"; a: string; extra: number };
type B = { kind: "b"; b: number };
function build(): (Full | B)[] {
  return [{ kind: "a", a: "x", extra: 1 }, { kind: "b", b: 7 }];
}
function lift(): ({ kind: "a"; a: string } | B)[] {
  return build();
}
const src = build();
const dst: ({ kind: "a"; a: string } | B)[] = src;
for (const v of dst) {
  console.log(v.kind);
  if (v.kind === "a") {
    v.a = "w";
    console.log(v.a);
  } else console.log(v.b);
}
const first = src[0];
console.log(first !== undefined && first.kind === "a" ? first.a : "-");
for (const v of lift()) console.log(v.kind, v.kind === "a" ? v.a : String(v.b));
console.log(JSON.stringify(dst));
