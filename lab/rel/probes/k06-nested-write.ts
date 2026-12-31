interface NarrowS { get?: (id: string) => string }
interface Narrow { stores: NarrowS }
interface Wide { stores: { get: (id: string) => string; extra: () => number }; destroy(): string }
const source: Wide = { stores: { get: (id) => "a" + id, extra: () => 1 }, destroy: () => "destroyed" };
const v: Narrow = source;
v.stores = { get: (id) => "w" + id };
console.log("source reads", source.stores.get("3"));
