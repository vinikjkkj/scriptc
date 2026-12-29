// Corpus 28311: a member written undefined, literally or through a variable, keeps its key in a literal that also has a
// conditional spread.
interface Item { id: string; a?: boolean | undefined; b?: number | undefined }
const yes = JSON.parse("true") as boolean;
const u: boolean | undefined = yes ? undefined : true;
function show(tag: string, d: Item): void {
  console.log(tag, Object.keys(d).join(","), "a" in d, "b" in d, JSON.stringify(d), d.a, d.b);
}
show("literal", { id: "x", a: undefined, ...(yes ? { b: 1 } : {}) });
show("variable", { id: "x", a: u, ...(yes ? { b: 1 } : {}) });
show("off", { id: "x", a: u, ...(yes ? {} : { b: 2 }) });
show("mirror", { id: "x", a: undefined, ...(!yes ? { b: 2 } : {}) });
show("never", { id: "x", ...(yes ? { b: 1 } : {}) });
