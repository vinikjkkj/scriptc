// Class instances read and written through a narrower element record.
class C {
  id: string;
  n: number;
  constructor(id: string, n: number) {
    this.id = id;
    this.n = n;
  }
}
function build(): C[] {
  return [new C("a", 1), new C("b", 2)];
}
const src = build();
const dst: { id: string }[] = src;
dst[0]!.id = "z";
console.log(src[0]!.id, dst[0]!.id, dst[1]!.id);
src[1]!.id = "y";
console.log(dst[1]!.id, dst.map((d) => d.id).join(","));
