/** @param {number[]} p */
function f(p) { p.push(2); }
const a = [];
a.push(1);
f(a);
console.log(a.length, JSON.stringify(a));
