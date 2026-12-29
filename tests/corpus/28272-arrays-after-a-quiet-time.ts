// Big arrays built before and after quiet times long enough for the runtime to give its kept memory back.
function build(n: number, k: number): number[] {
  const a: number[] = [];
  for (let i = 0; i < n; i++) a.push(i * k);
  return a;
}

function sum(a: number[]): number {
  let s = 0;
  for (const v of a) s += v;
  return s;
}

function round(k: number): void {
  console.log(sum(build(1500, k)), sum(build(1500, k + 1)), sum(build(5000, k)));
  const fresh = new Array<number>();
  for (let i = 0; i < 700; i++) fresh.push(k);
  console.log(fresh.length, sum(fresh), fresh[699], fresh[700]);
}

round(1);
setTimeout(() => {
  round(2);
  setTimeout(() => round(3), 2600);
}, 2600);
