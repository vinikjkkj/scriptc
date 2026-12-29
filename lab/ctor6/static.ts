interface R { a?: string; b?: number }
class Box { a = "x"; b = 1 }
const box = new Box();
const r: R = box;
r.a = "rec";
console.log("record write", r.a, box.a);
box.b = 2;
console.log("instance write", r.b, box.b);
const again: R = box;
console.log("same", r === again);
console.log(r);
