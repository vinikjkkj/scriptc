// A record arm lifted while a union is re-tagged: tag read, write and serialization reach one object.
type Full = { kind: "a"; a: string; extra: number };
type B = { kind: "b"; b: number };
function make(which: boolean): Full | B {
  return which ? { kind: "a", a: "x", extra: 1 } : { kind: "b", b: 7 };
}
for (const which of [true, false]) {
  const src = make(which);
  const v: { kind: "a"; a: string } | B = src;
  console.log(v.kind);
  if (v.kind === "a") {
    v.a = "w";
    console.log(v.a, src.kind === "a" ? src.a : "-");
  } else console.log(v.b);
  console.log(JSON.stringify(v));
}
