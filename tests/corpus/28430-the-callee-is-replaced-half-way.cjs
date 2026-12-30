// A loop whose elements repeat with a period: the shape where the result of i-P may be reused for i.
// A variable and an object member that hold the callee are assigned inside the loop.
// Wrong shortcut caught: the function reached by the same name is another one
'use strict';

const table = { conv: (x) => ({ v: x + '1' }) };
function run(src) {
  let plain = (x) => ({ v: x + 'a' });
  let s = '';
  for (let i = 0; i < src.length; i++) {
    const r = plain(table.conv(src[i]).v); // call
    s += r.v + ';';
    if (i === 1) plain = (x) => ({ v: x + 'b' });
    if (i === 3) table.conv = (x) => ({ v: x + '2' });
  }
  return s;
}
console.log(run(['m', 'm', 'm', 'm', 'm', 'm']));
