// An operand that looks the same on every turn is an accessor.
'use strict';

let n = 0;
class Setting {
  get k() {
    return n++;
  }
}
const setting = new Setting();
function conv(a, b) {
  return { value: a + b };
}
function run() {
  const out = new Array(3);
  for (let i = 0; i < 3; i++) out[i] = conv('x', setting.k);
  console.log(out[0].value, out[1].value, out[2].value);
}
run();
