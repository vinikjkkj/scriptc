// A loop whose elements repeat with a period: the shape where the result of i-P may be reused for i.
// Through a second name of the array, the loop copies the next element over the one just used.
// Wrong shortcut caught: comparing with what element i-P holds NOW, not with what was passed
'use strict';

function conv(x) {
  return { v: x + '!' };
}
function run(src) {
  const alias = src;
  let s = '';
  for (let i = 0; i < src.length; i++) {
    const r = conv(src[i]); // call
    s += r.v;
    if (i + 1 < alias.length) alias[i] = alias[i + 1];
  }
  return s + ' ' + src.join('');
}
console.log(run(['a', 'b', 'c', 'd', 'e']));
