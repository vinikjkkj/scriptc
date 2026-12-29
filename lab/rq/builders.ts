interface Item { id: string; a?: boolean | undefined; b?: number | undefined }
function show(tag: string, d: Item): void {
  console.log(tag, Object.keys(d).join(","), "a" in d, "b" in d, JSON.stringify(d));
}
class Impl {
  id = "c";
  a: boolean | undefined = undefined;
  b?: number;
}
show("class", new Impl());
const src: Record<string, unknown> = {};
src[JSON.parse('"id"') as string] = "k";
src[JSON.parse('"a"') as string] = undefined;
show("keyed", src as unknown as Item);
const acc = {} as Item;
acc.id = "w";
acc.a = undefined;
show("written", acc);
