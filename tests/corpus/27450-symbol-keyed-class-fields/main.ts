// A field keyed by a module-level unique symbol (`private [STATE]: T`) is an ordinary slot of the instance: declared,
// assigned in the constructor or later, inherited, imported, read through an untyped value, and listed by no
// string-key walk.
import { Base, KIND } from "./lib.ts";

const STATE = Symbol("state");
const COUNT = Symbol();
const LATE = Symbol("late");
const OPT = Symbol("opt");

interface State {
  port?: number;
  name?: string;
}

class A {
  private [STATE]: State;
  [COUNT] = 1;
  plain = 2;
  constructor() {
    this[STATE] = {};
  }
  set port(v: number) {
    this[STATE].port = v;
  }
  get port(): number {
    return this[STATE].port ?? -1;
  }
  bump(): number {
    this[COUNT] += 1;
    return this[COUNT];
  }
}

class B extends A {
  extra = "x";
  poke(): string {
    this[STATE].name = "b";
    return `${this[STATE].name} ${this[COUNT]}`;
  }
}

const a = new A();
a.port = 8;
console.log(a.port, a.bump(), a.bump());
const b = new B();
console.log(b.port, b.bump(), b.poke());
const u: any = b;
console.log(typeof u[STATE], u[COUNT], u[STATE].name, STATE in u, Object.keys(u).join());
for (const k in u) console.log("in", k);
console.log(b);

class C {
  [STATE]: State = { name: "c" };
  k = 1;
  twice(): number {
    this[STATE].port = (this[STATE].port ?? 0) + 2;
    return this[STATE].port ?? 0;
  }
}
const c = new C();
c.twice();
console.log(c.twice(), c);

class D {
  [LATE]!: { n: number };
  [OPT]?: string;
  constructor() {
    this.init();
  }
  init(): void {
    this[LATE] = { n: 4 };
  }
  show(): string {
    return `${this[LATE].n} ${this[OPT]}`;
  }
  set(v: string): void {
    this[OPT] = v;
  }
}
const d = new D();
console.log(d.show());
d.set("yes");
console.log(d.show());

class E extends D {
  [OPT]?: string = "own";
}
console.log(new E().show());

class Sub extends Base {
  n = 1;
  rename(v: string): void {
    this[KIND] = v;
  }
}
const s = new Sub();
s.rename("sub");
console.log(s.who(), s[KIND], s);
