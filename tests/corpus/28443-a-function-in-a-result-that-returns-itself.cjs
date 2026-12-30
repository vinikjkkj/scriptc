// A loop whose elements repeat with a period: the shape where the result of i-P may be reused for i.
// The function in each result returns its own name.
// Wrong shortcut caught: a function without captures written in the callee is shared between results
'use strict';

function conv(x) {
  return {
    v: x,
    g: function me() {
      return me;
    },
  };
}
function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i]); // call
  return (out[0].g() === out[1].g()) + ' ' + (out[0].g() === out[0].g);
}
console.log(run(['a', 'a']));
