// From one turn on the callee reads a getter the engine runs, and no statement of its own says that anything moved.
'use strict';

const box = new Function(process.argv.length > 99 ? 's' : '', 'let n = 1; return { get k() { return n++; } };')();
let reading = false;
function conv(x) {
  if (x === 'z') reading = true;
  return { v: x + (reading ? box.k : 0) };
}
function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i]); // call
  let s = '';
  for (let i = 0; i < out.length; i++) s += out[i].v + ';';
  return s;
}
console.log(run(['a', 'b', 'a', 'b', 'a', 'z', 'a', 'b', 'a', 'b']));
