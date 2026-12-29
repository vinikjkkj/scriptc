interface Session { regId: number; prevId: number; mid: number; name: string; key: Uint8Array; list: number[] }
function loop(s: Session, n: number): number {
  let cur: Session = s;
  let acc = 0;
  for (let i = 0; i < n; i++) {
    cur = { ...cur, regId: i };
    acc += cur.regId + cur.mid;
  }
  return acc;
}
function time(tag: string, s: Session): void {
  let best = 1e18;
  let r = 0;
  for (let k = 0; k < 7; k++) {
    const t0 = performance.now();
    r = loop(s, 2000000);
    const d = performance.now() - t0;
    if (d < best) best = d;
  }
  console.log(tag, r, "ms", best.toFixed(1));
}
const base = { regId: 1, prevId: 2, mid: 3, name: "n", key: new Uint8Array(32), list: [1] };
time("no-grant", base);
