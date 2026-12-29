// Corpus 28314: a later write, a delete and a copy see the keys the conditional literal wrote.
interface Item { id: string; a?: boolean | undefined; b?: number | undefined }
const yes = JSON.parse("true") as boolean;
function show(tag: string, d: Item): void {
  console.log(tag, Object.keys(d).join(","), "a" in d, "b" in d, JSON.stringify(d), Object.entries(d).length);
}
const d: Item = { id: "x", ...(yes ? { a: undefined } : {}) };
show("built", d);
show("copy", { ...d });
d.a = true;
show("set", d);
d.a = undefined;
show("unset", d);
d.b = 4;
show("added", d);
delete d.a;
show("deleted", d);
show("copy2", { ...d });
