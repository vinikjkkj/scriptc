interface Row { a?: string | null; b?: number | string; d?: number }
class Box { a: string | null = "x"; b = 1; d = 4 }
function cast(h: any): Row { return h; }
function run(): void {
  const held = new Box();
  const view: Row = cast(held);
  view.a = undefined;
  const { a = "dflt" } = view;
  console.log(a, view.a);
}
run();
