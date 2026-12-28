// Twenty thousand dynamic objects are built, dropped, and the program stays quiet past the idle trim, which frees what the runtime's free lists kept of them;
// then they are built again. Every value that comes off a list after that must be whole.
// The sanitized lane cannot check this: it builds with SCR_RC_AUDIT, which compiles the free lists out. It was checked once under ASan without the audit,
// with a planted stale list head going red.
const proto: any = { tag: "proto", n: 0 };

function build(round: number): string {
  const out: any[] = [];
  for (let i = 0; i < 20000; i++) {
    const o: any = Object.create(proto);
    o.n = i;
    o["key" + ((i + round) % 50)] = [i, String(i)];
    o.nested = JSON.parse('{"a":1,"b":[1,2,3],"c":"x"}');
    out.push(o);
  }
  let sum = 0;
  for (const o of out) sum += o.n + o.nested.b[2] + o.tag.length;
  return String(sum) + " " + JSON.stringify(out[7]) + " " + JSON.stringify(out[out.length - 1]);
}

async function main(): Promise<void> {
  for (let round = 0; round < 3; round++) {
    console.log(round, build(round));
    await new Promise<void>((resolve) => setTimeout(resolve, 1600));
  }
}
void main();
