// Each call makes a symbol of its own.
'use strict';

function conv(a) {
  return { value: Symbol('made') };
}
function run() {
  const out = new Array(3);
  for (let i = 0; i < 3; i++) out[i] = conv('x');
  console.log(out[0].value === out[1].value, new Set([out[0].value, out[1].value, out[2].value]).size);
}
run();
