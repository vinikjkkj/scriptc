// A loop whose elements repeat with a period: the shape where the result of i-P may be reused for i.
// The definition object passed beside each element is written half way.
// Wrong shortcut caught: the other argument, changed by the loop through another name
'use strict';

const def = { type: 3, tz: { name: 'Z' } };
function conv(x, d) {
  return { v: x + d.type + d.tz.name };
}
function run(src, d) {
  const other = def;
  let s = '';
  for (let i = 0; i < src.length; i++) {
    const r = conv(src[i], d); // call
    s += r.v + ';';
    if (i === 2) other.type = 8;
    if (i === 4) other.tz.name = 'L';
  }
  return s;
}
console.log(run(['k', 'k', 'k', 'k', 'k', 'k', 'k'], def));
