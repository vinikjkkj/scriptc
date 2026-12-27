// A static array handed to untyped code is a live view: an element read answers from the static array, whatever either side did since.
function at(x: any, i: number): unknown {
  return x[i];
}
function all(x: any): string {
  let out = "";
  for (let i = 0; i < x.length; i += 1) out += `[${String(x[i])}:${typeof x[i]}]`;
  return out;
}
function keyed(x: any, k: any): unknown {
  return x[k];
}
function keep(x: any): any {
  return x;
}

const strings: string[] = ["a", "b", "c"];
const s = keep(strings);
console.log(all(s), at(s, 3), at(s, -1), at(s, 1.5), at(s, -0), at(s, NaN), at(s, 4294967296), keyed(s, "0"), keyed(s, "01"), s[2]);
strings[1] = "B";
console.log(all(s), at(s, 1), s[1]);
strings[1] = "b" + String(strings.length);
console.log(all(s));
strings.push("d");
console.log(all(s), at(s, 3));
strings.pop();
strings.pop();
console.log(all(s), at(s, 2), at(s, 3));
s.push("e");
console.log(all(s), strings.join(","), at(s, 2));
s[0] = "z";
console.log(all(s), strings.join(","), at(s, 0));
s.pop();
console.log(all(s), strings.length);
s.length = 1;
console.log(all(s), at(s, 1), strings.length);
console.log(all(keep(keep(s))));

const nums: number[] = [0, -0, 1.5, NaN];
const n = keep(nums);
console.log(all(n), Object.is(at(n, 1), -0), Object.is(at(n, 0), -0));
nums[0] = -0;
console.log(Object.is(at(n, 0), -0), at(n, 2));

const bools: boolean[] = [true, false];
const b = keep(bools);
console.log(all(b));
bools[1] = true;
console.log(all(b), at(b, 1));

const cells: (string | null)[] = ["one", null, "three"];
const c = keep(cells);
console.log(all(c), at(c, 0) === at(c, 0), at(c, 1), at(c, 2));
cells[1] = "two";
cells[0] = null;
console.log(all(c));
cells[2] = "thr" + "ee".slice(0);
console.log(all(c), at(c, 2));
cells.push(null);
cells.push("five");
console.log(all(c), at(c, 4), at(c, 5));
cells.length = 2;
console.log(all(c), at(c, 2));

const mixed: (string | number | undefined)[] = ["x", 7, undefined];
const m = keep(mixed);
console.log(all(m));
mixed[0] = 8;
mixed[1] = "y";
console.log(all(m), at(m, 0), at(m, 1), at(m, 2));

const loose: any[] = [{ v: 1 }, [2], "s", 3, null, undefined, true];
const l = keep(loose);
console.log(at(l, 0) === at(l, 0), at(l, 0) === loose[0], at(l, 1) === at(l, 1), at(l, 2), at(l, 3), at(l, 4), at(l, 5), at(l, 6));
const obj: any = at(l, 0);
obj.v = 2;
console.log(JSON.stringify(loose[0]));
loose[0] = { v: 9 };
console.log(JSON.stringify(at(l, 0)), at(l, 0) === loose[0]);

const holes: number[] = new Array<number>(3);
holes[2] = 3;
const h = keep(holes);
console.log(at(h, 0), at(h, 1), at(h, 2), all(h));

let total = 0;
const big: (string | null)[] = [];
for (let i = 0; i < 2000; i += 1) big.push(i % 3 === 0 ? null : "cell" + i);
const g = keep(big);
for (let round = 0; round < 3; round += 1) {
  for (let i = 0; i < g.length; i += 1) {
    const v = g[i];
    if (v !== null) total += v.length;
  }
  big[round + 1] = "changed" + round;
}
console.log(total);
