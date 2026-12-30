// A loop that makes equal calls and waits between them: other code runs while it is suspended and changes what the callee reads.
'use strict';

const types = { code: 1 };
function conv(x) {
  return { v: x + types.code };
}

async function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) {
    out[i] = conv(src[i]);
    await null;
  }
  const seen = [];
  for (let i = 0; i < out.length; i++) seen.push(out[i].v);
  return seen.join(',');
}

const done = run(['a', 'a', 'a']);
types.code = 2;
done.then((s) => console.log(s));
