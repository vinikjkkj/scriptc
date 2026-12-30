// The function in a result returns itself: two results hold two functions.
'use strict';

function conv(a) {
  return { value: a, g: function me() { return me; } };
}
function run() {
  const out = new Array(3);
  for (let i = 0; i < 3; i++) out[i] = conv('x');
  console.log(out[0].g.call(null) === out[1].g.call(null), out[0].value);
}
run();
