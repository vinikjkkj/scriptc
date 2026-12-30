// What must NOT be freed: a callback held outside, an owner with another reference, and an owner on a longer cycle.
class Cmd {
  resolve: any;
  reject: any;
  other: { back: Cmd } | null = null;
  name: string;
  constructor(name: string) {
    this.name = name;
    this.resolve = () => "res " + this.name;
    this.reject = () => "rej " + this.name;
  }
}
const callbacks: any[] = [];
const owners: Cmd[] = [];
const long: Cmd[] = [];
for (let i = 0; i < 900; i++) {
  const c = new Cmd("c" + i);
  if (i % 3 === 0) callbacks.push(c.resolve);
  else if (i % 3 === 1) {
    owners.push(c);
    const again = c;
    again.resolve();
  } else {
    c.other = { back: c };
    if (i % 90 === 2) long.push(c);
  }
}
let out = "";
for (let i = 0; i < callbacks.length; i += 70) out += callbacks[i]() + ";";
for (let i = 0; i < owners.length; i += 70) out += owners[i]!.resolve() + owners[i]!.reject() + ";";
for (const c of long) out += c.other!.back.reject() + ";";
console.log(out);
