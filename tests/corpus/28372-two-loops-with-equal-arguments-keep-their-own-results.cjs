// Two loops call two different functions with the same arguments: an earlier result belongs to the loop that made it.
'use strict';

function conv(x) {
  return { v: 'a' + x };
}

function convOther(x) {
  return { v: 'b' + x };
}

function run(src) {
  const first = new Array(src.length);
  for (let i = 0; i < src.length; i++) first[i] = conv(src[i]);
  const second = new Array(src.length);
  for (let i = 0; i < src.length; i++) second[i] = convOther(src[i]);
  const seen = [];
  for (let i = 0; i < first.length; i++) seen.push(first[i].v + second[i].v);
  return seen.join(',');
}
console.log(run([1, 1, 2, 'x', 'x', 1]));
