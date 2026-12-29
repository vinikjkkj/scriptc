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
  d = 4;
}

function open(): { held: any; view: Row } {
  const held: any = new Box();
  const view: Row = held;
  return { held, view };
}
function show(tag: string, held: any, view: Row): void {
  console.log(tag, view.a, view.b, view.c, view.d, view.e, "|", held.a, held.b, held.c, held.d, held.e);
}

const w = open();
show("read", w.held, w.view);
w.view.a = "written";
show("write declared", w.held, w.view);
w.view.c = "added";
show("write absent", w.held, w.view);
w.view.b = (w.view.b ?? 0) + 5;
show("compound", w.held, w.view);
w.view.e ??= "filled";
w.view.a ??= "kept";
show("nullish", w.held, w.view);
console.log("in", "a" in w.view, "c" in w.view, "e" in w.view, "zz" in (w.view as object));
console.log("keys", Object.keys(w.view).join("|"));
const names: string[] = [];
for (const k in w.view) names.push(k);
console.log("for-in", names.join("|"));
console.log("json", JSON.stringify(w.view));
console.log("spread", JSON.stringify({ ...w.view }));
console.log("assign", JSON.stringify(Object.assign({}, w.view)));

const x = open();
console.log("optional absent", x.view.c === undefined, x.view.e === undefined, "c" in x.view);
x.view.a = null;
x.view.a = "again";
show("rewrite", x.held, x.view);

const y = open();
delete y.view.d;
show("delete", y.held, y.view);
console.log("after delete", "d" in y.view, Object.keys(y.view).join("|"), JSON.stringify(y.view));
y.view.d = 9;
show("re-add", y.held, y.view);
console.log("after re-add", Object.keys(y.view).join("|"), JSON.stringify(y.view));
