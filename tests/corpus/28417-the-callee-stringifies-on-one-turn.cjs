// Only one element makes the callee stringify an object whose toJSON counts.
'use strict';

let m = 0;
const c = {
  toJSON() {
    return 'j' + m++;
  },
};
function conv(x) {
  let j = '';
  if (x === 'z') j = JSON.stringify(c);
  return { v: x + j + m };
}
function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i]); // call
  let s = '';
  for (let i = 0; i < out.length; i++) s += out[i] ? out[i].v + ';' : '-;';
  return s;
}
console.log(run(['a', 'b', 'a', 'b', 'a', 'z', 'a', 'b', 'a', 'b']), m);
