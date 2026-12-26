// Object.create(Object.getPrototypeOf(x), Object.getOwnPropertyDescriptors(x)) over an instance whose class mixes in
// EventEmitter (the ioredis shape). The clone SHARES the _events object and COPIES _eventsCount and _maxListeners, so
// the two sides can disagree; a count that reaches 0 gives THAT side a fresh _events and the two part.
import { EventEmitter } from "events";

function applyMixin(derivedConstructor, mixinConstructor) {
  Object.getOwnPropertyNames(mixinConstructor.prototype).forEach((name) => {
    Object.defineProperty(derivedConstructor.prototype, name, Object.getOwnPropertyDescriptor(mixinConstructor.prototype, name));
  });
}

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
  }
  hello() {
    return "hello " + this.name;
  }
}

applyMixin(R, EventEmitter);

function clone(value) {
  return Object.create(Object.getPrototypeOf(value), Object.getOwnPropertyDescriptors(value));
}

function show(step, a, b) {
  console.log(
    step,
    "| src", a._eventsCount, a.listenerCount("e"), a.listenerCount("f"), a.eventNames().join(),
    "| clone", b._eventsCount, b.listenerCount("e"), b.listenerCount("f"), b.eventNames().join(),
    "|", a._events === b._events,
  );
}

function raw(x) {
  return x._maxListeners;
}

const s = new R("one");
s.on("e", (v) => console.log("e1", v));
const c = clone(s);
console.log(Object.keys(s).join(), "/", Object.keys(c).join());
console.log(c === s, c instanceof R, Object.getPrototypeOf(c) === Object.getPrototypeOf(s), c.hello(), c.base(), c.tag, ((s.bag.n = 5), c.bag.n));
show("after clone", s, c);
c.on("f", (v) => console.log("f1", v));
show("clone.on f", s, c);
s.on("e", (v) => console.log("e2", v));
show("src.on e", s, c);
console.log(s.emit("f", "from src"), c.emit("e", "from clone"));
c.removeAllListeners("e");
show("clone.removeAll e", s, c);
c.removeAllListeners("f");
show("clone.removeAll f", s, c);
s.on("e", (v) => console.log("e3", v));
show("src.on e again", s, c);
console.log(s.emit("e", 1), c.emit("e", 2));

const d = clone(s);
d.once("o", (v) => console.log("once", v));
show("once registered", s, d);
console.log(s.emit("o", "by src"), d.emit("o", "again"));
show("once fired", s, d);

const t = new R("two");
t.on("e", () => {});
const u = clone(t);
u.removeAllListeners();
show("clone.removeAllListeners()", t, u);
u.on("e", () => {});
show("then clone.on", t, u);

const v = new R("three");
const h = () => console.log("h");
v.on("e", h);
const w = clone(v);
v.off("e", h);
show("src.off last", v, w);

const m = new R("four");
m.setMaxListeners(3);
const n = clone(m);
n.setMaxListeners(7);
console.log(m.getMaxListeners(), n.getMaxListeners(), raw(m), raw(n));

c.name = "cloned";
console.log(s.hello(), c.hello());

// Either side may go first: the table and the listeners stay while one of the two is alive.
function onlyTheClone() {
  const a = new R("five");
  a.on("e", (x) => console.log("kept", x));
  return clone(a);
}
function onlyTheSource() {
  const a = new R("six");
  a.on("e", (x) => console.log("kept", x));
  clone(a);
  return a;
}
onlyTheClone().emit("e", "after the source");
onlyTheSource().emit("e", "after the clone");

// A listener that names its own emitter, registered through both sides: cycles through the shared table.
function cycles() {
  const loop = new R("seven");
  const twin = clone(loop);
  loop.on("e", () => console.log("loop", loop.name));
  twin.once("e", () => console.log("twin", twin.name));
  loop.emit("e");
  loop.emit("e");
  twin.once("never", () => console.log(twin.name));
}
for (let i = 0; i < 3; i++) cycles();
console.log("done");
