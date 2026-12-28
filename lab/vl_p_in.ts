interface Link {
  name: string;
  next: Link | null;
}
interface Stored extends Link {
  at: number;
}
const store = new Map<string, Stored>();
store.set("c", { name: "c", next: null, at: 7 });
function read(name: string): Link | null {
  const r = store.get(name);
  if (!r) return null;
  return r;
}
const c = read("c");
if (c) {
  c.next = c;
  console.log(c.name, c.next.name);
  console.log("at" in c, "name" in c);
}
