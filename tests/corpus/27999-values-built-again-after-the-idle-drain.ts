// Twenty thousand dynamic objects are built, dropped, and the program stays quiet past the idle trim, which frees what the runtime's free lists kept of them;
// then they are built again. Every value that comes off a list after that must be whole.
// The sanitized lane cannot check this: it builds with SCR_RC_AUDIT, which compiles the free lists out. It was checked once under ASan without the audit,
// with a planted stale list head going red.
const proto: any = { tag: "proto" };
for (let round = 0; round < 3; round++) {
  let out: any[] = [];
  for (let i = 0; i < 20000; i++) {
    const o: any = Object.create(proto);
    o.n = i;
    o["key" + ((i + round) % 50)] = [i, String(i)];
    o.nested = JSON.parse('{"a":1,"b":[1,2,3],"c":"x"}');
    out.push(o);
  }
  let sum = 0;
  for (const o of out) {
    const n: number = o.n;
    const b: number = o.nested.b[2];
    const tag: string = o.tag;
    sum += n + b + tag.length;
  }
  console.log(round, sum, JSON.stringify(out[7]), JSON.stringify(out[out.length - 1]));
  out = [];
  await new Promise<void>((resolve) => setTimeout(resolve, 1600));
}
export {};
