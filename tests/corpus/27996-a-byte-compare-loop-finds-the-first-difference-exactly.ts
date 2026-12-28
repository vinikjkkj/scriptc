/* A loop whose only effect is `if (x !== y)` over two byte ranges. Every case is answered as the loop answers it: differences at every
 * offset, ranges that end inside or past either value, one buffer compared with itself, overlapping views and bounds that are no index. */
function compare(a: Uint8Array, i: number, b: Uint8Array, j: number, n: number): number {
  for (let k = 0; k < n; k += 1) {
    const x = a[i + k];
    const y = b[j + k];
    if (x !== y) return x - y;
  }
  return 1000;
}

function where(a: Uint8Array, b: Uint8Array, from: number, n: number): string {
  for (let k = from; k < n; k++) {
    if (a[k] !== b[k]) return `${k}:${a[k]}:${b[k]}`;
  }
  return "none";
}

function differences(a: Uint8Array, b: Uint8Array, i: number, n: number): string {
  let count = 0;
  let last = -1;
  for (let k = 0; k < n; k += 1) {
    const x = a[k];
    const y = b[k + i];
    if (x !== y) {
      count += 1;
      last = k;
    }
  }
  return `${count}@${last}`;
}

const size = 41;
const left = new Uint8Array(size);
const right = Buffer.alloc(size);
for (let i = 0; i < size; i += 1) {
  left[i] = (i * 7) % 251;
  right[i] = (i * 7) % 251;
}

const out: string[] = [];
for (let at = 0; at < size; at += 1) {
  right[at] = (right[at] + 1) % 256;
  out.push(`${compare(left, 0, right, 0, size)} ${where(left, right, 0, size)} ${differences(left, right, 0, size)}`);
  right[at] = left[at];
}
console.log(out.join(";"));
console.log(compare(left, 0, right, 0, size), where(left, right, 0, size), differences(left, right, 0, size));

/* ranges that leave a value: one side ends first, both end together, the start is outside */
const short = left.subarray(0, 19);
console.log(compare(left, 0, short, 0, 41), compare(short, 0, left, 0, 41), where(left, short, 0, 41), where(short, left, 3, 30));
console.log(compare(short, 0, short, 0, 64), where(short, short, 0, 64), differences(short, short, 0, 64), differences(short, left, 0, 64));
console.log(compare(left, 40, right, 40, 1), compare(left, 41, right, 41, 4), compare(left, 100, right, 0, 4), compare(left, 0, right, 100, 4));
console.log(compare(left, 0, right, 0, 0), compare(left, 0, right, 0, -3), where(left, right, 50, 60), where(left, right, 7, 3));

/* one buffer, and two views over the same bytes */
console.log(compare(left, 0, left, 0, size), compare(left, 0, left, 1, size), compare(left, 3, left, 3, 20));
const whole = new Uint8Array([5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 6]);
console.log(compare(whole, 0, whole.subarray(1), 0, 30), where(whole, whole.subarray(1), 0, 17), where(whole.subarray(0, 9), whole.subarray(9), 0, 9));

/* bounds that are no index */
const odd = [NaN, -1, -8, 0.5, 2.5, -0, 1e12, Infinity];
for (const v of odd) {
  console.log(v, compare(left, v, right, 0, 12), compare(left, 0, right, v, 12), where(left, right, v, 12), differences(left, right, v, 12));
}
console.log(compare(left, 0, right, 0, 12.5), compare(left, 0, right, 0, NaN), where(left, right, 0, 40.5));
