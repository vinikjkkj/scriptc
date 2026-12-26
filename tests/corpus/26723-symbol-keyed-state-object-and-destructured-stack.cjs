"use strict";
// agent-base's shapes: state kept in an object under a symbol key and written
// member by member, and `const { stack } = new Error()`.
const INTERNAL = Symbol("state");
class Box {
  constructor() {
    this[INTERNAL] = {};
  }
  set(v) {
    this[INTERNAL].current = v;
    this[INTERNAL].count = (this[INTERNAL].count || 0) + 1;
  }
  clear() {
    this[INTERNAL].current = undefined;
  }
  get() {
    return this[INTERNAL].current + " " + this[INTERNAL].count;
  }
}
const b = new Box();
console.log(b.get());
b.set("a");
b.set("b");
console.log(b.get());
b.clear();
console.log(b.get());
function here() {
  const { stack } = new Error("boom");
  if (typeof stack !== "string") return "no stack";
  return stack.split("\n")[0];
}
console.log(here());
function both() {
  const { stack: s, message } = new Error("m");
  return typeof s + " " + message;
}
console.log(both());
