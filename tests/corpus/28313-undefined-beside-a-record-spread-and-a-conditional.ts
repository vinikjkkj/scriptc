// Corpus 28313: the same beside a spread of a record, over a plain source and over one read from parsed data.
interface Item { id: string; a?: boolean | undefined; b?: number | undefined }
const yes = JSON.parse("true") as boolean;
const parsed = JSON.parse('{"id":"p"}') as Item;
const plain: Item = { id: "q" };
function show(tag: string, d: Item): void {
  console.log(tag, Object.keys(d).join(","), "a" in d, "b" in d, JSON.stringify(d));
}
for (const source of [parsed, plain]) {
  show("direct", { ...source, a: undefined, ...(yes ? { b: 1 } : {}) });
  show("off", { ...source, a: undefined, ...(yes ? {} : { b: 1 }) });
  show("two", { ...source, ...(yes ? { a: undefined } : { b: undefined }) });
  show("over", { ...source, a: true, ...(yes ? { a: undefined } : {}) });
  show("kept", { ...source, a: undefined, ...(yes ? {} : { a: false }) });
  show("source", { ...source });
}
