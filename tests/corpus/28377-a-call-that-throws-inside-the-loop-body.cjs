// A call that did not return stores nothing: the same arguments throw again, others still return.
'use strict';

function conv(x) {
  if (x === 'bad') throw 'no ' + x;
  return { v: x };
}

function run(src) {
  const out = new Array(src.length);
  let failed = 0;
  for (let i = 0; i < src.length; i++) {
    try {
      out[i] = conv(src[i]);
    } catch (e) {
      failed++;
    }
  }
  const seen = [];
  for (let i = 0; i < out.length; i++) seen.push(out[i] ? out[i].v : '-');
  console.log(seen.join(), failed);
}
run(['a', 'bad', 'a', 'bad', 'b', 'bad']);
