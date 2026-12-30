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
  for (let i = 0; i < out.length; i++) out[i].f.call(sink, out[i].v);
  field('swap');
  const again = new Array(src.length);
  for (let i = 0; i < src.length; i++) again[i] = field(src[i]);
  for (let i = 0; i < again.length; i++) again[i].f.call(sink, again[i].v);
  console.log(s);
  console.log(sink.out);
}
run();
