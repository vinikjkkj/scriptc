// The eval engine has started: a loop with equal calls still answers like Node.
'use strict';

const state = { k: 1 };
const step = new Function(process.argv.length > 99 ? 's' : 's, t', 'return s.k + 1');
function conv(x) {
  return { v: x + state.k };
}

function run(src) {
  state.k = step(state);
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i]);
  return out[0].v + out[1].v + out[2].v;
}
console.log(run(['a', 'a', 'a']), run(['a', 'a', 'a']));
