interface Row { a?: string | null; b?: number | string; d?: number }
class Box { a: string | null = "x"; b = 1; d = 4 }
function run(): void {
  const held: any = new Box();
  const view: Row = held;
  view.b = "s";
  console.log(view.b, held.b);
  console.log(JSON.stringify(view));
}
run();
