// Each call makes its own function: two results of equal calls hold different ones, and a property written on one is not on the other.
'use strict';

function conv(x) {
  return { value: x, f: () => x };
}

function compared(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i]);
  console.log(out[0].f === out[1].f, new Set([out[0].f, out[1].f, out[2].f]).size);
}
function marked(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i]);
  out[0].f.tag = 'first';
  console.log(out[0].f.tag, out[1].f.tag);
}
compared([7, 7, 7]);
marked([7, 7, 7]);
