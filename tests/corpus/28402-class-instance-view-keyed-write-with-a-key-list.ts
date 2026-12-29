// A keyed write (`view[k] = v`) through a view of a class instance, on a record type whose writes are tracked in insertion order.
interface Row { a?: string | null; b?: number; c?: string }

const plain: Row = { a: "p" };
plain.c = "late";
console.log("plain", Object.keys(plain).join("|"));

class Box {
  a: string | null = "x";
  b = 1;
}

const held: any = new Box();
const view: Row = held;
function put(k: keyof Row, v: any): void {
  (view as any)[k];
  (view[k] as any) = v;
}
put("a", "keyed");
put("c", "added");
put("b", 7);
console.log("keyed", view.a, view.b, view.c, "|", held.a, held.b, held.c);
console.log("keys", Object.keys(view).join("|"), JSON.stringify(view));
