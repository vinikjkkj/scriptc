/* `[...set]`, `[...map.keys()]`, `[...map.values()]`, `[...map]`: the literal is a fresh array every time and owns what it holds. */
type Node = { name: string; next: Node | null };

const suffix = String(process.argv.length > 99 ? "x" : "y");
const words = new Set<string>();
const numbers = new Set<number>();
const table = new Map<string, number>();
for (let i = 0; i < 20; i += 1) {
  words.add("w" + (i % 11) + suffix);
  numbers.add(i % 7);
  table.set("t" + (i % 5) + suffix, i);
}
words.delete("w3" + suffix);
words.delete("w0" + suffix);
numbers.delete(0);
table.delete("t2" + suffix);

const a = [...words];
const b = [...words];
console.log(a === b, a.length, b.join());
a.push("extra");
words.add("late" + suffix);
console.log(a.join(), b.join(), words.size);
a.sort();
console.log(a.join(), [...words].join());

const n = [...numbers];
n[0] = 100;
const again: number[] = [...numbers];
console.log(n.join(), again.join(), again === n);

const k = [...table.keys()];
const v = [...table.values()];
const e = [...table];
const e2 = [...table.entries()];
k.push("z");
v.reverse();
console.log(k.join(), v.join(), JSON.stringify(e), e2.length, e === e2, [...table.keys()].join());

const emptyWords = new Set<string>();
const none = [...emptyWords];
none.push("one");
console.log(none.join(), emptyWords.size);

/* record elements keep their own copy path */
const first: Node = { name: "first" + suffix, next: null };
const second: Node = { name: "second" + suffix, next: first };
first.next = second;
const nodes = new Set<Node>([first, second]);
const list = [...nodes];
nodes.clear();
console.log(list.length, list[0] === first, list[1].next?.name, nodes.size);

let total = 0;
for (let i = 0; i < 300; i += 1) {
  const s = new Set<string>(["a" + i, "b" + i]);
  const copy = [...s];
  s.clear();
  total += copy[0].length + copy[1].length;
}
console.log(total);
