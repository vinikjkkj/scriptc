interface Row { a?: string | null; b?: number | string; d?: number }
class Box { a: string | null = "x"; b = 1; d = 4 }
function run(): void {
  const held: any = new Box();
  const view: Row = held;
  view.d = undefined;
  console.log(view.d, held.d);
  console.log(JSON.stringify(view));
}
run();
