// `X & XShape` where X is a data interface of a package's declaration file and XShape only restates X's fields (the type protobufjs 7.5 gives a
// field read through a decoded message: `X.$Properties & X.$Shape`).
import type { ItemProperties, ItemShape } from "pb";

type Decoded = ItemProperties & ItemShape;
function decode(text: string): Decoded {
  if (text.length > 1) return { name: text, child: decode(text.slice(1)) };
  return { name: text };
}
let decoded: Decoded;
decoded = decode("abc");
const plain: ItemProperties = decoded;
console.log(decoded.name, decoded.child?.name, plain.child?.child?.name ?? "-");
function show(items: { item: Decoded }[]): void {
  for (const entry of items) console.log(entry.item.name, entry.item.child === undefined);
}
show([{ item: decoded }, { item: decode("z") }]);
function pick(value: Decoded): { value: ItemProperties | null } {
  return { value: value.child ?? null };
}
console.log(pick(decoded).value?.name, pick(decode("z")).value === null);
