// A result that holds a mutable object is not shared: each element keeps its own.
'use strict';

function conv(x) {
  return { v: [x] };
}

function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i]);
  out[0].v[0] = 'z';
  console.log(out[0].v[0], out[1].v[0]);
}
run(['a', 'a']);
