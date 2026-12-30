// What a result has is asked or changed after the loop: each equal call must have given an object of its own.
'use strict';

function conv(x) {
  return { value: x, extra: 1 };
}

function deleted(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i]);
  delete out[0].extra;
  console.log(out[0].extra, out[1].extra);
}
function asked(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i]);
  console.log('value' in out[0], 'other' in out[1]);
}
function listed(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i]);
  console.log(Object.keys(out[0]).join(','));
}
function spread(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i]);
  const a = { ...out[0] };
  const b = out[1];
  b.value = 9;
  console.log(a.value, out[0].value, out[1].value);
}
deleted([1, 1]);
asked([1, 1]);
listed([1, 1]);
spread([1, 1]);
