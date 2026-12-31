// A thisArg of forEach on an untyped array reaches the callback, for the whole walk and after a throw.
const a: any = JSON.parse("[1,2,3]");
const self: any = JSON.parse('{"name":"self"}');
const other: any = JSON.parse('{"name":"other"}');

a.forEach(function (this: any, v: any) {
  console.log(this.name, v);
  a.forEach(function (this: any, w: any) {
    if (w === v) console.log("inner", this.name, w);
  }, other);
  console.log("still", this.name);
}, self);

try {
  a.forEach(function (this: any, v: any) {
    if (v === 2) throw new Error("stop in " + this.name);
  }, self);
} catch (e) {
  console.log((e as Error).message);
}
a.forEach((v: any) => console.log("arrow", v), self);

// An arrow keeps its own `this`, whatever thisArg says.
function outer(this: any): void {
  a.forEach((v: any) => console.log("lexical", this.name, v), self);
}
const run: any = outer;
run.call(other);
