// A loop whose elements repeat with a period: the shape where the result of i-P may be reused for i.
// Another task changes the module state the callee reads while the loop awaits.
// Wrong shortcut caught: what the callee reads can change while the loop is suspended
'use strict';

let unit = 's';
function conv(x) {
  return { v: x + unit };
}
async function run(src) {
  let s = '';
  for (let i = 0; i < src.length; i++) {
    const r = conv(src[i]); // call
    s += r.v + ';';
    if (i === 1) setImmediate(() => (unit = 'ms'));
    await new Promise((done) => setImmediate(done));
  }
  return s;
}
run([5, 5, 5, 5, 5]).then((s) => console.log(s));
