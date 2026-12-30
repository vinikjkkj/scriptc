// A function field that writes what it captured: two calls must give two counters.
'use strict';

function conv(x) {
  let n = 0;
  return { v: x, next: () => ++n };
}

function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i]);
  console.log(out[0].next.call(null), out[1].next.call(null), out[0].next.call(null));
}
run(['c', 'c']);
