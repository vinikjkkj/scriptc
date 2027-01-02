interface Row { a?: string | null; b?: number | string; d?: number }
class Box { a: string | null = "x"; b = 1; d = 4 }
function run(): void {
  const held: any = new Box();
  const view: Row = held;
  view.a = undefined;
  const { a = "dflt" } = view;
  console.log(a, view.a);
}
run();
