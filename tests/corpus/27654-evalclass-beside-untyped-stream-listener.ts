/* eslint-disable @typescript-eslint/no-explicit-any -- the point is values held only as dynamic values */
// A class evaluated per call and a 'data' listener registered through a dynamic stream, in one program: each is released while the
// other is live, before and after the first class value is made.
import { PassThrough } from "node:stream";

function getParser(width: number): any {
  return class Row {
    read(i: number): string {
      return "#" + (i + width);
    }
  };
}

function listen(label: string): void {
  const p: any = new PassThrough();
  const gone = (c: any): void => console.log("removed fired", String(c));
  p.on("data", gone);
  p.removeListener("data", gone);
  p.once("data", (c: any) => console.log(label, "data", String(c)));
  p.on("error", (e: any) => console.log(label, "error", e.message));
  p.write(label);
  p.destroy(new Error("boom"));
}

listen("before");
let text = 0;
for (let i = 0; i < 2000; i++) {
  const P: any = getParser(i % 7);
  const row: any = new P();
  text += row.read(i).length;
  if (i % 500 === 0) listen("during" + i);
}
console.log(text);
listen("after");
