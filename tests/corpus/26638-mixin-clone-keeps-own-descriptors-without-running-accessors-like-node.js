// A clone of a mixed-in emitter instance takes every own descriptor: symbol and non-enumerable properties, and an
// accessor as an accessor (the clone does not run it).
import { EventEmitter } from "events";

function applyMixin(derivedConstructor, mixinConstructor) {
  Object.getOwnPropertyNames(mixinConstructor.prototype).forEach((name) => {
    Object.defineProperty(derivedConstructor.prototype, name, Object.getOwnPropertyDescriptor(mixinConstructor.prototype, name));
  });
}

const TOKEN = Symbol("token");

class Commander {
  constructor() {
    this.tag = "base";
  }
  base() {
    return 7;
  }
}

class R extends Commander {
  constructor(name) {
    super();
    EventEmitter.call(this);
    this.name = name;
    this.bag = { n: 1 };
    this[TOKEN] = "sym";
    Object.defineProperty(this, "hidden", { value: 41, enumerable: false, writable: true, configurable: true });
    Object.defineProperty(this, "size", { get: () => { console.log("getter ran"); return this.bag.n; }, enumerable: true, configurable: true });
  }
  hello() {
    return "hello " + this.name;
  }
}

applyMixin(R, EventEmitter);

function clone(value) {
  return Object.create(Object.getPrototypeOf(value), Object.getOwnPropertyDescriptors(value));
}
const s = new R("one");
const c = clone(s);
console.log("cloned");
console.log(`${c[TOKEN]} ${c.hidden} ${Object.keys(c).includes("hidden")} ${Object.keys(c).includes("size")}`);
c.hidden = 42;
console.log(`${s.hidden} ${c.hidden}`);
s.bag.n = 3;
console.log(`${c.size}`);
