'use strict';
const Packet = require('./packet.cjs');
const { field } = require('./params.cjs');
function run() {
  const src = [];
  for (let i = 0; i < 40; i++) src.push(i % 2 ? 'b' : 'a');
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = field(src[i]);
  const sink = new Packet();
  let s = '';
  for (let i = 2; i < out.length; i++) { s += (out[i].f === out[i - 2].f) + '' + (out[i].g === out[i - 2].g) + (out[i].f === out[i].g) + ','; out[i].f.call(sink, out[i].v); out[i].g.call(sink, out[i].v, 1, 2); }
  console.log(s);
  console.log(sink.out);
}
run();
