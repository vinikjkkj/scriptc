// The same with a source that is itself handed to untyped code, so its shape can be a view.
interface Stored {
  name: string;
  count: number;
}
interface Named {
  name: string;
}

const records = new Map<string, Stored>();
records.set("k", JSON.parse('{"name":"a","count":1}') as Stored);
records.set("p", { name: "c", count: 2 });

function get(key: string): Named | undefined {
  return records.get(key);
}

function rename(value: unknown): void {
  (value as Record<string, unknown>)["name"] = "b";
}

for (const key of ["k", "p"]) {
  const narrow = get(key);
  rename(narrow);
  console.log(records.get(key)?.name, narrow?.name, records.get(key)?.count);
  if (narrow) console.log(JSON.stringify(narrow));
}
