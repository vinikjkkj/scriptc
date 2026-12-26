// mysql2's `ExecuteValues` shape: a recursive union naming Blob beside typed arms, holding real Blobs.
type Value = string | number | null | Blob | Uint8Array | Value[] | { [key: string]: Value };

function show(v: Value): string {
  if (v === null) return "null";
  if (typeof v === "string") return "s:" + v;
  if (typeof v === "number") return "n:" + v;
  if (v instanceof Uint8Array) return "u:" + v.length;
  if (Array.isArray(v)) return "[" + v.map(show).join(",") + "]";
  if (v instanceof Blob) return "blob(" + v.size + "," + v.type + ")";
  return "{" + Object.keys(v).map((k) => k + "=" + show(v[k]!)).join(",") + "}";
}

// The untyped side of a library: what a parameter serializer sees.
function serialize(value: unknown): string {
  if (value instanceof Blob) return "Blob " + JSON.stringify(value);
  return typeof value + " " + JSON.stringify(value);
}

function back(value: unknown): Value {
  return value as Value;
}

async function main(): Promise<void> {
  const blob = new Blob(["hello", " world"], { type: "text/plain" });
  const file = new File(["abc"], "a.txt");
  const params: Value[] = [blob, "a", 1, null, new Uint8Array(2), [blob, ["b", file]], { k: blob, deep: { f: file } }];
  console.log(show(params));
  for (const p of params) console.log(serialize(p));
  console.log(show(back(blob)), show(back([1, blob])), show(back({ x: blob, y: "z" })));
  const held: Value = blob;
  console.log(held === blob, held === file);
  if (held instanceof Blob) console.log(await held.text(), held.slice(0, 5).size);
}

main().catch((e) => console.log("error", String(e)));
