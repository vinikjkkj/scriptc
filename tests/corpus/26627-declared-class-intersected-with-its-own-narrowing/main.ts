// `X & XShape` where X is a data class of a package's declaration file and XShape only restates X's fields (protobufjs 7.5's decode result).
import type { Item, ItemProperties, ItemShape } from "pb";

type Decoded = Item & ItemShape;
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
