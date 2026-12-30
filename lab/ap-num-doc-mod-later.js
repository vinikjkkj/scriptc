/** @param {number[]} p */
function f(p) { keep = p; }
let keep = null;
const a = [];
a.push(1);
f(a);
a.push(2);
console.log(keep.length, keep === a, JSON.stringify(keep));
