// The callee refuses one element after moving what it reads; the loop is left and entered again.
'use strict';

let unit = 0;
function conv(x) {
  if (x === 'z') {
    unit++;
    throw new Error('at ' + unit);
  }
  return { v: x + unit };
}
function run(src) {
  let s = '';
  for (let k = 0; k < 2; k++) {
    const out = new Array(src.length);
    let done = 0;
    try {
      for (let i = 0; i < src.length; i++) {
        out[i] = conv(src[i]); // call
        done = i + 1;
      }
    } catch (e) {
      s += '[' + e.message + ']';
    }
    for (let i = 0; i < done; i++) s += out[i].v + ';';
  }
  return s;
}
console.log(run(['a', 'b', 'a', 'b', 'a', 'z', 'a', 'b', 'a', 'b']));
