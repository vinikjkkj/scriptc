// The program can evaluate text and does not: its loops with equal calls are what they are in any other program.
'use strict';

if (process.argv.length > 99) console.log(new Function(process.argv[99])());
function conv(x) {
  return { v: x + 1, plain: x.constructor === Object };
}

function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i]);
  return out[0].v + out[1].v + out[2].v;
}
console.log(run([1, 1, 1]), run(['a', 'a', 'a']));
