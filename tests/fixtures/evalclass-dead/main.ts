/* eslint-disable @typescript-eslint/no-explicit-any -- the point is a class value held only as a dynamic value */
// mysql2's binary parser shape: a class evaluated per query, held only as a dynamic value. Nothing keeps one.
function getParser(width: number): any {
  function pad(i: number): string {
    return "#" + (i + width);
  }
  return class BinaryRow {
    read(i: number): string {
      return pad(i);
    }
  };
}
function parse(width: number): any {
  const P: any = getParser(width);
  return new P();
}
let text = 0;
for (let i = 0; i < 20000; i++) {
  const row: any = parse(i % 7);
  text += row.read(i).length;
}
console.log(text);
