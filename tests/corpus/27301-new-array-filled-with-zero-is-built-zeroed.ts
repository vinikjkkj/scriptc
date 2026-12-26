// `new Array(n).fill(0)` builds a number[] of n zeros in one step. Every read, write, growth and enumeration must be what the two-step form gives, and the
// forms that are not exactly that (-0, a range, another value, a variable, an array someone already holds) must keep their own meaning.
function show(tag: string, a: number[]): void {
  let zeros = 0;
  let seen = 0;
  a.forEach((v) => { seen++; if (Object.is(v, 0)) zeros++; });
  console.log(tag, a.length, seen, zeros, a[0], a[a.length - 1], a[a.length], 0 in a);
}
for (const n of [0, 1, 4, 5, 100, 1023, 1025, 16000, 70000]) {
  const a: number[] = new Array(n).fill(0);
  show("zeros", a);
  if (n > 3) {
    a[2] = 7;
    a[n - 2] = 9;
    a.push(1);
    console.log(a.indexOf(9), a.length, a.reduce((s, v) => s + v, 0), a.slice(0, 4).join(","), a.pop(), a.length);
  }
  a.push(3);
  a.length = 2;
  console.log(a.join("|"), a.length);
}
const neg: number[] = new Array(3).fill(-0);
console.log(Object.is(neg[0], -0), Object.is(neg[2], -0));
const base: number[] = new Array(6);
const ranged = base.fill(0, 2);
show("ranged", ranged);
console.log(ranged.join(";"), 1 in ranged, 2 in ranged);
const five: number[] = new Array(3).fill(5);
console.log(five.join(","));
let z = 0;
const varz: number[] = new Array(3).fill(z);
console.log(varz.join(","));
const held: number[] = new Array(4);
const same = held.fill(0);
console.log(same === held, held.join(","), JSON.stringify(held));
for (const bad of [-1, 1.5, NaN, 4294967296]) {
  try {
    const x: number[] = new Array(bad).fill(0);
    console.log("no throw", x.length);
  } catch (e) {
    console.log((e as Error).name, (e as Error).message);
  }
}
const many: number[][] = [];
for (let i = 0; i < 200; i++) {
  const m: number[] = new Array(2000).fill(0);
  console.log(i % 50 === 0 ? m[1999] + m[i] : "", i);
  m[i] = i;
  if (i % 3 === 0) many.push(m);
}
console.log(many.length, many[many.length - 1]![198]);
