interface Session { regId: number; prev: number[] }
function show(tag: string, s: Session): void {
  console.log(tag, Object.keys(s).join(","), JSON.stringify(s));
}
const src: { a?: number; regId: number; prev: number[]; b: number } = { a: 1, regId: 6, prev: [6], b: 2 };
delete src.a;
src.a = 3;
show("readd", src as unknown as Session);
console.log(Object.keys(src).join(","));
