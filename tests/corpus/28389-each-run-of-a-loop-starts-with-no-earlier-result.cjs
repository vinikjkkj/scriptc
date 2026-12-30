// The same loop run again, after module state changed, must call again.
'use strict';

let m = 0;
function conv(a) {
  return { value: a + m };
}
function run() {
  for (let j = 0; j < 2; j++) {
    m = j;
    const out = new Array(3);
    for (let i = 0; i < 3; i++) out[i] = conv('x');
    console.log(out[0].value, out[2].value);
  }
}
run();
