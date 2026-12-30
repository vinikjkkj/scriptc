// The loop's own counter is shared with the function it calls: no two calls are equal.
'use strict';

let k;
function conv(a) {
  return { value: a + k };
}
function module_counter() {
  const out = new Array(3);
  for (k = 0; k < 3; k++) out[k] = conv('x');
  console.log(out[0].value, out[1].value, out[2].value);
}
function captured_counter() {
  let n = 0;
  function near(a) {
    return { value: a + n };
  }
  const out = new Array(3);
  for (let i = 0; i < 3; i++, n++) out[i] = near('x');
  console.log(out[0].value, out[1].value, out[2].value);
}
module_counter();
captured_counter();
