// The callee asks a value for its constructor: the builtin, an own value, an own getter, a replaced prototype row. The getter counts its runs.
'use strict';

let runs = 0;
const plain = { a: 1 };
const own = { constructor: 'mine' };
const gotten = {
  get constructor() {
    runs++;
    return Object;
  },
};
const bytes = Buffer.from('ab');
const shapes = [plain, own, gotten, bytes];
function conv(x) {
  const v = shapes[x];
  return { x, isObject: v.constructor === Object, isBuffer: v.constructor === Buffer, text: typeof v.constructor };
}

function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i]);
  const seen = [];
  for (let i = 0; i < out.length; i++) seen.push([out[i].x, out[i].isObject, out[i].isBuffer, out[i].text].join(' '));
  console.log(seen.join('\n'), 'runs', runs);
}
const keys = [0, 0, 1, 1, 2, 2, 2, 3, 3];
run(keys);
Buffer.prototype.constructor = Object;
run(keys);
Object.prototype.constructor = Buffer;
run(keys);
