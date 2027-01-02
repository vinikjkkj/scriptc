interface Row { a?: string | null; b?: number | string; d?: number }
class Box { a: string | null = "x"; b = 1; d = 4 }
function cast(h: any): Row { return h; }
function run(): void {
  const held = new Box();
  const view: Row = cast(held);
  delete view.a;
  delete view.b;
  console.log(view.a, view.b, held.a, held.b);
  console.log("a" in view, "b" in view, Object.keys(view).join());
  console.log(JSON.stringify(view));
}
run();
