// A function of the callee run through its second body: the value is called as unknown with a plain object, and what that body writes is older
// state all the same.
let n = 0;

function conv(a: string): unknown {
  const h = (o: { k: number }): number => {
    const k = o.k;
    n++;
    return k;
  };
  const held: unknown = h;
  const g = held as any;
  g({ k: 1 });
  return { v: a + n };
}

function run(): void {
  const r: any[] = new Array(3);
  for (let i = 0; i < 3; i++) r[i] = conv("x");
  console.log(r[0].v, r[1].v, r[2].v);
}
run();
