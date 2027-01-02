// A class instance held as `any` or `unknown` and read as a record of its data members at the same types is the same object: writes go
// both ways and the identity holds. It was a copy. A record that widens a member keeps the copy, so that writing or deleting what the
// class slot cannot hold still runs; only the record side of it is printed.
interface Row {
  a: string | null;
  b: number;
  d: number;
}
interface Wide {
  a?: string | null;
  b?: number | string;
  d?: number;
}
class Box {
  a: string | null = "x";
  b = 1;
  d = 4;
}
function stored(): { held: any; view: Row } {
  const held: any = new Box();
  const view: Row = held;
  return { held, view };
}
const w = stored();
const v: Row = w.view;
v.a = "direct";
(w.held as Box).b = 9;
console.log(v.a, w.held.a, v.b, w.held.b, v === (w.held as Row));
console.log(v);

function asserted(): void {
  const held: any = new Box();
  const view = held as Row;
  view.a = "asserted";
  (held as Box).b = 2;
  console.log(view.a, held.a, view.b);
}
asserted();

function set(r: Row): void {
  r.a = null;
  r.d = 40;
}
function passed(): void {
  const held: any = new Box();
  set(held);
  console.log(held.a, held.d);
}
passed();

function returned(): void {
  const held: any = new Box();
  const give = (): Row => held;
  const r = give();
  r.b = 3;
  (held as Box).a = "later";
  console.log(held.b, r.a);
}
returned();

function listed(): void {
  const held: any = new Box();
  const rows: Row[] = [held];
  rows[0]!.a = "listed";
  (held as Box).d = 5;
  console.log(held.a, rows[0]!.d);
}
listed();

function unknownHeld(): void {
  const held: unknown = new Box();
  const view = held as Row;
  view.a = "unknown";
  console.log(view.a, (held as Box).a);
}
unknownHeld();

function reassigned(): void {
  let held: any = new Box();
  const view: Row = held;
  view.a = "let";
  console.log(held.a);
  held = null;
  console.log(view.a, view.b);
}
reassigned();

function clear(r: Wide): void {
  r.a = undefined;
  r.d = undefined;
  console.log(r.a, r.d, "a" in r, Object.keys(r).join());
  console.log(JSON.stringify(r));
}
function text(r: Wide): void {
  r.b = "s";
  console.log(r.b, JSON.stringify(r));
}
function widened(): void {
  const held: any = new Box();
  clear(held);
  text(held);
}
widened();
