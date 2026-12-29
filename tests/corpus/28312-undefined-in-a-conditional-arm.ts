// Corpus 28312: an arm that writes undefined writes the key; the arm not taken writes nothing.
interface Item { id: string; a?: boolean | undefined; b?: number | undefined }
const yes = JSON.parse("true") as boolean;
const u: boolean | undefined = yes ? undefined : true;
function show(tag: string, d: Item): void {
  console.log(tag, Object.keys(d).join(","), "a" in d, "b" in d, JSON.stringify(d), d.a, d.b);
}
for (const c of [yes, !yes]) {
  show("literal", { id: "x", ...(c ? { a: undefined } : {}) });
  show("variable", { id: "x", ...(c ? { a: u } : {}) });
  show("falsearm", { id: "x", ...(c ? {} : { a: undefined }) });
  show("two", { id: "x", ...(c ? { b: undefined } : { a: undefined }) });
  show("twomirror", { id: "x", ...(c ? { a: undefined } : { b: undefined }) });
  show("values", { id: "x", ...(c ? { a: u, b: 3 } : { b: undefined }) });
}
