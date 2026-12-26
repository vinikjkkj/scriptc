// applyMixin(Y, EventEmitter): a `function` listener that reads `this` gets the INSTANCE (the object emit() was called
// on; for once, the one it was registered on), not the emitter the compiler keeps inside it. The registering members
// answer the instance too, so chains and comparisons hold.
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
}

class R extends Commander {
  constructor(name) {
    super();
    EventEmitter.call(this);
    this.name = name;
    this.seen = 0;
  }
  fire(v) {
    return this.emit("e", v);
  }
}

applyMixin(R, EventEmitter);

function clone(value) {
  return Object.create(Object.getPrototypeOf(value), Object.getOwnPropertyDescriptors(value));
}

const s = new R("one");
s.on("newListener", function (name) {
  console.log("newListener", name, this.name, this === s);
});
const back = s.on("e", function (v) {
  console.log("on", v, this.name, this === s, this.tag, ++this.seen);
});
console.log(back === s, back.name);
s.once("e", function () {
  console.log("once", this.name, this === s);
});
s.addListener("e", function () {
  console.log("add", this.name);
});
s.prependListener("e", function () {
  console.log("prepend", this.name);
});
s.prependOnceListener("e", function () {
  console.log("prependOnce", this.name);
});
console.log(s.emit("e", "outside"), s.fire("inside"), s.seen);

s.on("error", function (err) {
  console.log("error", err.message, this.name, this === s);
});
s.emit("error", new Error("boom"));

s.on("f", function () {
  console.log("f", this.name);
}).once("g", function () {
  console.log("g", this.name);
}).emit("f");
console.log(s.emit("g"), s.emit("g"));

// The instance held by an untyped value.
const box = JSON.parse('{"held": null}');
box.held = s;
box.held.on("h", function (v) {
  console.log("h", v, this.name, this === s);
});
box.held.emit("h", "untyped");
s.emit("h", "typed");

// One function over two instances.
function shared(v) {
  console.log("shared", v, this.name);
}
const t = new R("two");
s.on("k", shared);
t.on("k", shared);
s.emit("k", 1);
t.emit("k", 2);
s.off("k", shared);
console.log(s.listenerCount("k"), t.listenerCount("k"));

// A cloned emitter: `on` listeners get the object emit() was called on, `once` the one they were registered on.
const c = clone(s);
c.name = "cloned";
s.emit("h", "by source");
c.emit("h", "by clone");
c.once("o", function () {
  console.log("once on clone", this.name, this === c);
});
s.once("p", function () {
  console.log("once on source", this.name, this === s);
});
s.emit("o");
c.emit("p");

// The listener drops the last outside reference to its instance while another is still to run.
let held = new R("dropped");
held.on("d", function () {
  held = new R("other");
  console.log("first", this.name);
});
held.on("d", function () {
  console.log("second", this.name, held.name);
});
held.emit("d");

// Instances their own listeners refer to: cycles that must still be freed.
function cycles(i) {
  const a = new R("cyc" + i);
  const b = clone(a);
  b.name = "twin" + i;
  a.on("e", function () {
    console.log("cycle", this.name, a.name);
  });
  a.once("never", function () {
    console.log(this.name, a.name, b.name);
  });
  b.once("never2", function () {
    console.log(this.name, b.name);
  });
  a.emit("e");
  b.emit("e");
}
for (let i = 0; i < 3; i++) cycles(i);
console.log("done");
