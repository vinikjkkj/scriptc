/* eslint-disable @typescript-eslint/no-explicit-any -- the point is a class value held only as a dynamic value */
// A class expression evaluated per call, held only as a dynamic value: the class value may be dropped and made again while the class
// lives on in its instances, and nothing the program can ask may tell the difference (identity, keys, own properties).
function getParser(width: number): any {
  function pad(i: number): string {
    return "#" + (i + width);
  }
  return class Row {
    static kind = "row" + width;
    klass(): any {
      return Row;
    }
    read(i: number): string {
      return pad(i);
    }
  };
}
function parse(width: number): any {
  const P: any = getParser(width);
  return new P();
}

// per-call classes that nothing keeps
let text = 0;
for (let i = 0; i < 20000; i++) {
  const row: any = parse(i % 7);
  text += row.read(i).length;
}
console.log(text);

// the class value is dropped; the instance brings it back, over and over
const kept: any = parse(3);
console.log(kept.klass() === kept.klass(), kept.klass().name, kept.klass().kind);
console.log(kept instanceof kept.klass(), parse(3) instanceof kept.klass(), parse(3).klass() === kept.klass());
const again: any = kept.klass();
console.log(again === kept.klass(), new again() instanceof kept.klass(), new again().read(1));

// Map and Set keyed by a class value that was dropped in between
const byClass = new Map<any, number>();
const seen = new Set<any>();
const holder: any = parse(4);
byClass.set(holder.klass(), 11);
seen.add(holder.klass());
console.log(byClass.get(holder.klass()), byClass.has(holder.klass()), seen.has(holder.klass()), seen.size);
seen.add(holder.klass());
console.log(seen.size, byClass.has(parse(4).klass()));

// an own property written on the class value outlives every dynamic holder of it
function mark(row: any, key: string, value: number): void {
  row.klass()[key] = value;
}
const written: any = parse(5);
mark(written, "extra", 42);
for (let i = 0; i < 200; i++) parse(i % 3);
console.log(written.klass().extra, written.klass().kind, written.klass() === written.klass());
mark(written, "extra", 43);
console.log(written.klass().extra);

function define(row: any): void {
  Object.defineProperty(row.klass(), "hidden", { value: 7, writable: true, enumerable: true, configurable: true });
}
const defined: any = parse(6);
define(defined);
console.log(defined.klass().hidden, Object.keys(defined.klass()).join(","));
console.log(Object.getOwnPropertyNames(written.klass()).indexOf("extra") >= 0);

// a ring the program builds itself through its own class value is still collected
for (let i = 0; i < 2000; i++) {
  const row: any = parse(i % 5);
  row.klass().last = row;
}
console.log("done");
