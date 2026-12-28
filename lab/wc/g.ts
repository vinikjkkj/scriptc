// The narrowing without a union or a container: a binding, then a call with an unknown parameter.
interface Stored {
  name: string;
  count: number;
}
interface Named {
  name: string;
}

const stored: Stored = { name: "a", count: 1 };
const narrow: Named = stored;

function rename(value: unknown): void {
  (value as Record<string, unknown>)["name"] = "b";
}

rename(narrow);
console.log(stored.name, narrow.name, stored.count);
console.log(JSON.stringify(narrow));
