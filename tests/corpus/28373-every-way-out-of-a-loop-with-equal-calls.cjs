// Loops that make equal calls and are left every way a loop can be left: break, continue, return, a throw, a jump to an outer label.
'use strict';

function conv(x) {
  return { v: 'c' + x };
}

function broken(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) {
    if (i === 3) break;
    if (i === 1) continue;
    out[i] = conv(src[i]);
  }
  return [out[0].v, out[2].v, out[3] === undefined].join();
}

function returned(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) {
    if (i === 2) return out[0].v + out[1].v;
    out[i] = conv(src[i]);
  }
  return 'end';
}

function thrown(src) {
  const out = new Array(src.length);
  try {
    for (let i = 0; i < src.length; i++) {
      if (i === 2) throw new Error('out at ' + out[1].v);
      out[i] = conv(src[i]);
    }
  } catch (e) {
    return e.message;
  }
  return 'end';
}

function outer(rows) {
  const seen = [];
  next: for (let r = 0; r < rows.length; r++) {
    const src = rows[r];
    const out = new Array(src.length);
    for (let i = 0; i < src.length; i++) {
      if (src[i] === 0) continue next;
      out[i] = conv(src[i]);
    }
    for (let i = 0; i < out.length; i++) seen.push(out[i].v);
  }
  return seen.join();
}

const src = [1, 1, 1, 1, 1];
for (let k = 0; k < 2; k++) console.log(broken(src), returned(src), thrown(src), outer([[1, 1], [1, 0, 1], [2, 2]]));
