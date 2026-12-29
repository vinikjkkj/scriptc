// A class instance read through a record type whose writes are tracked in insertion order: nothing is copied into the record at the cast, so
// every operation has to ask the instance.
interface Row { a?: string | null; b?: number; c?: string; d?: number; e?: string }

// a plain record of the same shape, written after construction: the shape keeps the order of late keys
const plain: Row = { a: "p" };
plain.c = "late";
plain.b = 2;
console.log("plain", Object.keys(plain).join("|"), JSON.stringify(plain));

class Box {
  a: string | null = "x";
  b = 1;
  c: string | undefined = undefined;
  d: number | undefined = 4;
  e: string | undefined = undefined;
}

function show(tag: string, held: any, view: Row): void {
  console.log(tag, view.a, view.b, view.c, view.d, view.e, "|", held.a, held.b, held.c, held.d, held.e);
}

const held: any = new Box();
const view: Row = held;
show("read", held, view);
view.a = "written";
show("write declared", held, view);
view.c = "added";
show("write absent", held, view);
view.b = (view.b ?? 0) + 5;
show("compound", held, view);
view.e ??= "filled";
view.a ??= "kept";
show("nullish", held, view);
console.log("in", "a" in view, "c" in view, "e" in view, "zz" in (view as object));
console.log("keys", Object.keys(view).join("|"));
const names: string[] = [];
for (const k in view) names.push(k);
console.log("for-in", names.join("|"));
console.log("json", JSON.stringify(view));
console.log("spread", JSON.stringify({ ...view }));
console.log("assign", JSON.stringify(Object.assign({}, view)));

const held2: any = new Box();
const view2: Row = held2;
console.log("optional absent", view2.c === undefined, view2.e === undefined, "c" in view2);
view2.a = null;
view2.a = "again";
show("rewrite", held2, view2);

const held3: any = new Box();
const view3: Row = held3;
delete view3.d;
show("delete", held3, view3);
console.log("after delete", "d" in view3, Object.keys(view3).join("|"), JSON.stringify(view3));
view3.d = 9;
show("re-add", held3, view3);
console.log("after re-add", Object.keys(view3).join("|"), JSON.stringify(view3));
