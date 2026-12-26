type Value = string | number | null | Blob | Uint8Array | Value[] | { [key: string]: Value };
function show(v: Value): string {
  if (v === null) return "null";
  if (v instanceof Uint8Array) return "u:" + v.length;
  if (Array.isArray(v)) return "[" + v.map(show).join(",") + "]";
  if (v instanceof Blob) return "blob";
  return "other";
}
console.log(show(["a", 1, null, new Uint8Array(2), [2, "b"], { k: "x" }]));
