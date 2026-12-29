// Each result holds a function that counts its own calls: equal calls must still give counters of their own.
'use strict';

function conv(x) {
  let n = 0;
  return { value: x, next: () => ++n };
}

function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i]);
  const seen = [];
  for (let i = 0; i < out.length; i++) seen.push(out[i].value + ' ' + out[i].next.call(null) + ' ' + out[i].next.call(null));
  console.log(seen.join('\n'));
}
run([1, 1, 1, 2, 2]);
