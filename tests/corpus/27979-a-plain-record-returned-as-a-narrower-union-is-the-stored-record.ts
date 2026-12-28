// A plain record read through a narrower type that then reaches untyped code: a write there reaches the record.
interface Stored {
  name: string;
  count: number;
}
interface Named {
  name: string;
}

const records = new Map<string, Stored>();
records.set("k", { name: "a", count: 1 });

function get(): Named | undefined {
  return records.get("k");
}

function rename(value: unknown): void {
  (value as Record<string, unknown>)["name"] = "b";
}

const narrow = get();
rename(narrow);
console.log(records.get("k")?.name, narrow?.name, records.get("k")?.count);
if (narrow) console.log(JSON.stringify(narrow));
const again = get();
if (narrow && again) console.log("identity", narrow === again);
