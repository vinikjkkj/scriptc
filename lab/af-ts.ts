function local_nums(n: number) {
  const a = [];
  for (let i = 0; i < n; i++) a.push(i);
  let s = 0;
  const t = performance.now();
  for (let r = 0; r < 8000; r++) s += a[r % n];
  console.log("ARR ts function nums n=" + n + " sum=" + s + " ms=" + (performance.now() - t).toFixed(2));
}
function closure_nums(n: number) {
  const a = [];
  for (let i = 0; i < n; i++) a.push(i);
  const get = (i: number) => a[i];
  let s = 0;
  const t = performance.now();
  for (let r = 0; r < 8000; r++) s += get(r % n);
  console.log("ARR ts closure nums n=" + n + " sum=" + s + " ms=" + (performance.now() - t).toFixed(2));
}
local_nums(1000);
local_nums(4000);
closure_nums(1000);
closure_nums(4000);
function local_objs(n: number) {
  const a = [];
  for (let i = 0; i < n; i++) a.push({ v: i, w: 'x' + i });
  let s = 0;
  const t = performance.now();
  for (let r = 0; r < 8000; r++) s += a[r % n].v;
  console.log("ARR ts function objs n=" + n + " sum=" + s + " ms=" + (performance.now() - t).toFixed(2));
}
function closure_objs(n: number) {
  const a = [];
  for (let i = 0; i < n; i++) a.push({ v: i, w: 'x' + i });
  const get = (i: number) => a[i].v;
  let s = 0;
  const t = performance.now();
  for (let r = 0; r < 8000; r++) s += get(r % n);
  console.log("ARR ts closure objs n=" + n + " sum=" + s + " ms=" + (performance.now() - t).toFixed(2));
}
local_objs(1000);
local_objs(4000);
closure_objs(1000);
closure_objs(4000);
export {};
