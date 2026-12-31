const a: any = JSON.parse("[1,2]");
const self: any = JSON.parse('{"name":"self"}');
a.forEach(function (this: any, v: any) {
  console.log("this", this?.name, v);
}, self);
