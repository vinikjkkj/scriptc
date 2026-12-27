// charCodeAt inside a loop over a string the loop does not write: every index and every representation answers as Node does.
function sum(s: string, start: number, end: number): string {
  const codes: number[] = [];
  for (let i = start; i < end; i += 1) codes.push(s.charCodeAt(i));
  return codes.join(",");
}
const ascii = "user.0:12@s.whatsapp.net";
const accented = "caf\u00e9@x";
const astral = "a\ud83d\ude00b";
// a NUL, a pair and an accent in one string: both halves of the pair are read
const mixed = "a\u0000\ud83d\ude00\u00e9";
for (const s of [ascii, accented, astral, mixed, ""]) {
  console.log(s.length, sum(s, 0, s.length));
  console.log(sum(s, -2, 2), sum(s, s.length - 1, s.length + 2), sum(s, 0.5, 3), sum(s, Number.NaN, 3));
}
console.log(sum("ab", 5, 1));

function steps(s: string): number[] {
  const out: number[] = [];
  let i = 0;
  while (i < s.length + 1) {
    out.push(s.charCodeAt(i + 0.75), s.charCodeAt(-i));
    i += 1;
  }
  let j = s.length;
  do {
    out.push(s.charCodeAt(j));
    j -= 1;
  } while (j >= -1);
  return out;
}
console.log(steps("hi\u00ff").join(","));

// the loop writes the string it reads: no index is answered from an earlier value
function grow(seed: string): string {
  let s = seed;
  const out: number[] = [];
  for (let i = 0; i < 6; i += 1) {
    out.push(s.charCodeAt(i));
    s += i === 2 ? "\u00e9" : "z";
    out.push(s.charCodeAt(s.length - 1));
  }
  return s + " " + out.join(",");
}
console.log(grow("ab"));

// declared inside the outer loop, read by the inner one
function nested(parts: string[]): number {
  let total = 0;
  for (let p = 0; p < parts.length; p += 1) {
    const part = parts[p]!;
    for (let i = 0; i < part.length; i += 1) total = total * 3 + part.charCodeAt(i);
    total %= 1000003;
  }
  return total;
}
console.log(nested(["abc", "d\u00e9f", "", "xyz"]));

function captured(s: string): number {
  let held = s;
  const swap = (): void => {
    held = held.toUpperCase() + "\u00fc";
  };
  let total = 0;
  for (let i = 0; i < 5; i += 1) {
    total = total * 7 + held.charCodeAt(i);
    swap();
  }
  return total % 100000;
}
console.log(captured("abcde"));

// an outer string read by two levels of loops, and written after them
let prefix = "0123456789";
function scan(rounds: number): number {
  let text = prefix;
  let total = 0;
  for (let r = 0; r < rounds; r += 1) {
    for (let i = 0; i < text.length; i += 1) total += text.charCodeAt(i);
  }
  text = text + "\u20ac";
  for (let i = 0; i < text.length; i += 1) total += text.charCodeAt(i);
  return total;
}
console.log(scan(3), scan(0));

async function later(s: string): Promise<number> {
  let total = 0;
  for (let i = 0; i < s.length; i += 1) {
    await null;
    total += s.charCodeAt(i);
  }
  return total;
}
later("async").then((n) => console.log(n));
