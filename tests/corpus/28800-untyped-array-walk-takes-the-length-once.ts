// forEach, map, filter, some, every, find and findIndex read the length ONCE,
// before the first call: an element appended by the callback is not visited.
// An element removed before its turn is skipped (find and findIndex see it as
// undefined), and an element replaced before its turn is read as it is then.
function list(): any {
  return JSON.parse("[1,2,3]");
}
let a: any = list();
a.forEach((v: any, i: any) => {
  console.log("forEach", v, i);
  if (a.length < 6) a.push(v * 10);
});
console.log(a.length, a.join(","));

a = list();
const m: any = a.map((v: any) => {
  if (a.length < 6) a.push(v * 10);
  return v + 1;
});
console.log(m.length, m.join(","), a.length);

a = list();
const f: any = a.filter((v: any) => {
  if (a.length < 6) a.push(v * 10);
  return true;
});
console.log(f.join(","), a.length);

a = list();
let n = 0;
console.log(a.some((v: any) => { n++; if (a.length < 6) a.push(7); return v === 7; }), n);
a = list();
n = 0;
console.log(a.every((v: any) => { n++; if (a.length < 6) a.push(-1); return v > 0; }), n);
a = list();
console.log(a.find((v: any) => { if (a.length < 6) a.push(9); return v === 9; }));
a = list();
console.log(a.findIndex((v: any) => { if (a.length < 6) a.push(9); return v === 9; }));

a = list();
a.forEach((v: any) => {
  console.log("shrink", v);
  if (v === 1) a.pop();
});
a = list();
console.log(a.find((v: any, i: any) => { if (i === 0) a.pop(); console.log("find sees", v, i); return false; }));
a = list();
const s: any = a.map((v: any) => {
  if (v === 1) a.pop();
  return v * 2;
});
console.log(s.length, 2 in s);

a = list();
a.forEach((v: any) => {
  console.log("replace", v);
  if (v === 1) a[2] = "x";
});
