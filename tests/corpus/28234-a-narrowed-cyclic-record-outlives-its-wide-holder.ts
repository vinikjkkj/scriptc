// A cyclic stored record held only through the narrow type: reads, the cycle and the release all go through the narrow name.
interface Link {
  name: string;
  next: Link | null;
}
interface Stored extends Link {
  at: number;
}
const store = new Map<string, Stored>();
function put(name: string, at: number): void {
  const s: Stored = { name, next: null, at };
  store.set(name, s);
}
function read(name: string): Link | null {
  const r = store.get(name);
  if (!r) return null;
  return r;
}
let total = 0;
for (let i = 0; i < 2000; i++) {
  put("a", i);
  put("b", i + 1);
  const a = read("a");
  const b = read("b");
  if (a && b) {
    a.next = b;
    b.next = a;
    store.delete("a");
    store.delete("b");
    if (a.next !== null && a.next.next !== null) total += a.next.next.name.length + b.name.length;
  }
}
console.log(total);
put("c", 7);
const c = read("c");
store.delete("c");
async function tick(): Promise<void> {
  await new Promise<void>((r) => setTimeout(r, 1));
  if (c) {
    c.next = c;
    // Listing a cyclic record must answer, not throw. Its extra member `at` is not asserted: a cyclic record keeps the field copy.
    console.log(c.name, c.next.name, Object.keys(c).join().startsWith("name,next"), "name" in c);
  }
}
void tick();
