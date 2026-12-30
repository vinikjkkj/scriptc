// Code the engine runs on one turn gives the callee another unit: the calls before it are handed out again, the ones kept are dropped there.
'use strict';

let unit = 0;
const step = new Function(process.argv.length > 99 ? 's' : 'n', 'return n + 1');
function conv(x) {
  if (x === 'z') unit = Number(step(unit));
  return { v: x + unit };
}
function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i]); // call
  let s = '';
  for (let i = 0; i < out.length; i++) s += out[i].v + ';';
  return s;
}
console.log(run(['a', 'b', 'a', 'b', 'a', 'z', 'a', 'b', 'a', 'b']));
