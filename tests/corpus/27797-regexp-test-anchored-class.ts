// RegExp test with one anchored character class answers without the engine; every other pattern, and the g, y and m flags, still go to it.
const subjects: string[] = [
  "", "0", "123", "0123456789", "12a", "a12", " 12", "12 ", "12\n", "\n12", "12\n34", "abc", "ABC", "aBc", "deadBEEF", "g", "_", "a_B9",
  "a-b", "-", ".", "a.b", "\\", "]", "[", "^", "$", "{", "}", "\u0000", "\u007f", "é", "12é", "é12", "１２", "١٢", "ſ", "\u212a",
  "\ud800", "a\ud83d\ude00", "\u00a0", "\u2028", "x".repeat(64), "f".repeat(64), "f".repeat(65),
];

const literals: RegExp[] = [
  /^\d+$/, /^\d*$/, /^[0-9]+$/, /^[0-9a-f]+$/i, /^[0-9A-F]+$/, /^[a-z]*$/i, /^[A-Za-z0-9_]*$/, /^\w+$/, /^\w+$/i, /^[\d]+$/,
  /^[\w-]+$/, /^[-\w.]+$/, /^[a\-z]+$/, /^[\\\]\[^$]+$/, /^[a-]+$/, /^[-a]+$/, /^[0-9a-f]{64}$/, /^\d{2}$/, /^\d{1,3}$/, /^\d{4,}$/,
  /^[a-c]{0,2}$/, /^[^0-9]+$/, /^\d+$/s, /^\d+$/u, /^[a-z]+$/iu, /^\w+$/iu, /^\d+$/m, /^[]$/, /^[.]+$/, /^[{}]+$/,
  /^\s+$/, /^\D+$/, /^a+$/, /^.+$/, /^\d+?$/, /^\d+\$/, /^[0-9]+[a-z]+$/, /\d+$/, /^\d+/,
];

const hits = (re: RegExp): string => subjects.map((s) => (re.test(s) ? "1" : "0")).join("");
for (const re of literals) console.log(String(re), hits(re));

const built: [string, string][] = [["^\\d+$", ""], ["^[0-9a-f]+$", "i"], ["^[A-Z_]{2,5}$", ""], ["^\\w*$", "s"], ["^[a-b0-1]+$", "u"], ["^[\\d-z]+$", ""]];
for (const [source, flags] of built) console.log(source, flags, hits(new RegExp(source, flags)));

const sticky = /^\d+$/g;
const seen: string[] = [];
for (const s of ["12", "12", "7", "x", "12"]) seen.push(`${sticky.test(s)}@${sticky.lastIndex}`);
console.log(seen.join(" "));
const y = /^[a-z]+$/y;
console.log(y.test("ab"), y.lastIndex, y.test("ab"), y.lastIndex);
const plain = /^\d+$/;
plain.lastIndex = 5;
console.log(plain.test("1"), plain.lastIndex);
