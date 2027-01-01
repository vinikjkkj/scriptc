// The array walks take the length once. A callback that shortens the array leaves indices
// that are gone: map leaves a hole there, the find family calls back with undefined.

// map into numbers, strings, records and optional strings: the gone indices stay holes
const a = [1, 2, 3, 4];
const nums = a.map((x) => {
  a.length = 2;
  return x * 10;
});
console.log(nums, nums.length, 2 in nums, 1 in nums, JSON.stringify(nums));

const b = [1, 2, 3, 4];
const strs = b.map((x) => {
  b.length = 2;
  return "s" + x;
});
console.log(strs, strs.length, 3 in strs, Object.keys(strs).join(), strs.join("|"));

const c = [1, 2, 3];
const recs = c.map((x) => {
  c.pop();
  return { n: x };
});
console.log(recs, recs.length, 2 in recs, JSON.stringify(recs));

const d = ["a", "b", "c"];
const opts: (string | undefined)[] = d.map((x): string | undefined => {
  d.length = 1;
  return x === "a" ? undefined : x;
});
console.log(opts, 0 in opts, 1 in opts);

// the find family over numbers
function shortened(): number[] {
  return [1, 2, 3, 4];
}
const n1 = shortened();
const seen1: string[] = [];
const f1 = n1.find((x, i) => {
  n1.length = 2;
  seen1.push(`${i}:${x}:${typeof x}`);
  return false;
});
console.log(seen1.join(), f1, f1 === undefined);

const n2 = shortened();
const f2 = n2.find((x): boolean => {
  n2.length = 1;
  return x === undefined;
});
console.log(f2, f2 === undefined, typeof f2);

const n3 = shortened();
const i3 = n3.findIndex((x) => {
  n3.length = 1;
  return x === undefined;
});
console.log(i3);

const n4 = shortened();
const seen4: string[] = [];
const f4 = n4.findLast((x, i, self) => {
  self.length = 2;
  seen4.push(`${i}:${x}`);
  return false;
});
console.log(seen4.join(), f4);

const n5 = shortened();
const f5 = n5.findLast((x): boolean => {
  n5.length = 0;
  return x === undefined;
});
console.log(f5 === undefined, n5.length);

const n6 = shortened();
const seen6: string[] = [];
const i6 = n6.findLastIndex((x, i) => {
  n6.length = 1;
  seen6.push(`${i}:${x}`);
  return i === 1;
});
console.log(seen6.join(), i6);

// cut, then grown again: an index below the new length is read again
const n7 = shortened();
const seen7: string[] = [];
n7.find((x, i) => {
  if (i === 0) n7.length = 1;
  if (i === 2) n7.push(7, 8, 9);
  seen7.push(`${i}:${x}`);
  return false;
});
console.log(seen7.join(), n7.length);

// the find family over unions with an undefined arm
const u1: (number | undefined)[] = [1, undefined, 3, 4];
const seenU: string[] = [];
const fu = u1.find((x, i) => {
  u1.length = 2;
  seenU.push(`${i}:${x}`);
  return false;
});
console.log(seenU.join(), fu);

const u2: (string | undefined)[] = ["a", "b", "c"];
const iu = u2.findIndex((x) => {
  u2.length = 1;
  return x === undefined;
});
console.log(iu);

const u3: (string | undefined)[] = ["a", "b", "c"];
const fl = u3.findLast((x): boolean => {
  u3.length = 1;
  return x === undefined;
});
console.log(fl, u3.length);

const u4: (string | undefined)[] = ["a", "b", "c"];
const il = u4.findLastIndex((x) => {
  u4.length = 1;
  return x === "a";
});
console.log(il);
