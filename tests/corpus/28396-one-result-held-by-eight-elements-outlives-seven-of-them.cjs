// One result may be held by eight elements: overwriting seven of them leaves the eighth whole.
'use strict';

function conv(x) {
  return { value: x + '-first' };
}
function other(x) {
  return { value: x + '-other' };
}
function run() {
  const out = new Array(8);
  for (let i = 0; i < 8; i++) out[i] = conv('x');
  for (let i = 0; i < 7; i++) out[i] = other('y' + i);
  const kept = [];
  for (let i = 0; i < 100; i++) kept.push({ value: 'z' + i });
  console.log(out[7].value, out[0].value, out[6].value, kept.length);
}
run();
