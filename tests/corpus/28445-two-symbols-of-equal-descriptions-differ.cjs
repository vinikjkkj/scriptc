// A loop whose elements repeat with a period: the shape where the result of i-P may be reused for i.
// Each result holds a new symbol of the same description.
// Wrong shortcut caught: a symbol is stored as if it were a value
'use strict';

function conv(x) {
  return { s: Symbol('of ' + x) };
}
function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i]); // call
  return (out[0].s === out[1].s) + ' ' + (out[0].s === out[2].s) + ' ' + out[2].s.description;
}
console.log(run(['a', 'a', 'a']));
