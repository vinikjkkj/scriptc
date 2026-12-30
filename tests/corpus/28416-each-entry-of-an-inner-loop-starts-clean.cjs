// The loop is entered twice by one call of its function, with the unit changed between.
'use strict';

let unit = 0;
function conv(x) {
  return { v: x + unit };
}
function run(src) {
  let s = '';
  for (let j = 0; j < 2; j++) {
    unit = j;
    const out = new Array(src.length);
    for (let i = 0; i < src.length; i++) out[i] = conv(src[i]); // call
    for (let i = 0; i < out.length; i++) s += out[i].v + ';';
  }
  return s;
}
console.log(run(['x', 'x', 'x']));
