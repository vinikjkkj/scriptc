// A loop that keeps each call's result in a fresh array it only reads: the shape where an earlier result may be reused.
// A call that did not return stores nothing.
'use strict';

const state = { tries: 0 };
function conv(x) {
  if (state.tries++ === 0) throw new Error('first');
  return { v: x + state.tries };
}
function once() {
  const out = new Array(3);
  for (let i = 0; i < 3; i++) {
    try {
      out[i] = conv('z');
    } catch (e) {
      out[i] = { v: e.message };
    }
  }
  return out[0].v + ',' + out[1].v + ',' + out[2].v;
}
console.log(once(), state.tries);
