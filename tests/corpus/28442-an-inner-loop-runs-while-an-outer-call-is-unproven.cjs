// A loop whose elements repeat with a period: the shape where the result of i-P may be reused for i.
// The callee reads a count, then calls through a table a function that moves it and runs a loop of its own.
// Wrong shortcut caught: a did-it-write flag that an inner loop of the same kind clears
'use strict';

let count = 0;
function inner(x) {
  return { v: x };
}
const hooks = [
  () => {
    count++;
    const out = new Array(2);
    for (let i = 0; i < 2; i++) out[i] = inner('y');
    return out[1].v;
  },
];
function conv(x) {
  const before = count;
  hooks[before % 1]();
  return { v: x + before };
}
function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i]); // call
  return out.map((r) => r.v).join(',');
}
console.log(run(['x', 'x', 'x']), count);
