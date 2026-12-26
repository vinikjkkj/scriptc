import { bigger, grow, isForm } from "./common.ts";
import * as common from "./common.ts";
const over3 = common.isForm(3);
export class A {
  n = 2;
  bigger = bigger;
  correct = over3;
  grow = grow;
  alias = common.bigger;
  size(): number { return this.n; }
}
export class B {
  n = 5;
  bigger = bigger;
  correct = isForm(20);
  size(): number { return this.n * 2; }
}
class Sub extends A {
  twiceGrown(): number { return this.grow(1) + this.grow(1); }
}
const a = new A();
const b = new B();
const s = new Sub();
console.log(a.bigger(b), b.bigger(a), a.alias(b), a.correct(), b.correct());
console.log(a.grow(4), a.n, a.correct(), s.twiceGrown(), s.n, s.bigger(a));
console.log(Object.keys(a).join(), a.bigger === b.bigger, bigger.call(a, b), grow.call(s, 10));
