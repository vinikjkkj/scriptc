class Conn {
  static count = 3;
  static key(a: string): string { return `k:${a}`; }
  n = 1;
}
const u: any = new Conn();
console.log("twice", u.constructor === u.constructor);
console.log("is class", u.constructor === Conn);
console.log("static", u.constructor.count, u.constructor.key("q"), u.constructor.name);
const s = new Set<unknown>();
s.add(u.constructor);
s.add(u.constructor);
console.log("set", s.size);
