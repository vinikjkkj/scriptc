// A job of the engine moves what the callee reads between one entry of the loop and the next.
'use strict';

let unit = 0;
const later = new Function(process.argv.length > 99 ? 's' : 'done', 'Promise.resolve().then(done)');
function conv(x) {
  return { v: x + unit };
}
function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i]); // call
  let s = '';
  for (let i = 0; i < out.length; i++) s += out[i].v + ';';
  return s;
}
async function main() {
  for (let k = 0; k < 2; k++) {
    console.log(run(['a', 'b', 'a', 'b']));
    later(() => {
      unit++;
    });
    await new Promise((done) => setImmediate(done));
  }
}
main();
