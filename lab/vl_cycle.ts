// a cyclic record read through a narrower name
interface Link {
  name: string;
  next: Link | null;
}
interface Stored extends Link {
  at: number;
}
const s: Stored = { name: "c", next: null, at: 7 };
s.next = s;
const n: Link = s;
console.log(n.name);
console.log(Object.keys(n).join());
console.log("at" in n);
