interface Row { a?: string | null; b?: number | string; d?: number }
class Box { a: string | null = "x"; b = 1; d = 4 }
function cast(h: any): Row { return h; }
function run(): void {
  const held = new Box();
  const view: Row = cast(held);
  Object.assign(view, { a: undefined });
  console.log(view.a, held.a);
  console.log("a" in view, JSON.stringify(view));
}
run();
