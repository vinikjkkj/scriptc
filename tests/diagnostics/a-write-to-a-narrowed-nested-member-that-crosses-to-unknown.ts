// The write would not reach the original object through a converting view, and the copy that keeps it ends keys the crossing lists.
interface NarrowS { get?: (id: string) => string }
interface Narrow { stores: NarrowS }
interface Wide { stores: { get: (id: string) => string; extra: () => number }; destroy(): string }
const source: Wide = { stores: { get: (id) => "a" + id, extra: () => 1 }, destroy: () => "destroyed" }
function probe(value: unknown): string { return typeof (value as { destroy?: () => string }).destroy }
const v: Narrow = source
console.log(v.stores.get!("1"), probe(v))
v.stores = { get: (id) => "w" + id }
console.log("narrow reads", v.stores.get!("2"))
console.log("source reads", source.stores.get("3"))
