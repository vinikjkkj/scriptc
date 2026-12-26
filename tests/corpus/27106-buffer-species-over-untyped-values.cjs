// Buffer[Symbol.species] over values the checker cannot type (ws's receiver keeps its chunks in an untyped list):
// the result shares the ArrayBuffer's memory for `x.buffer`, and copies a Buffer, as Uint8Array does.
const FastBuffer = Buffer[Symbol.species];

function run(list) {
function cut(n) {
  const buf = list[0];
  list[0] = new FastBuffer(buf.buffer, buf.byteOffset + n, buf.length - n);
  return new FastBuffer(buf.buffer, buf.byteOffset, n);
}

const whole = list[0];
const head = cut(3);
console.log(head.toString(), list[0].toString(), Buffer.isBuffer(head), head.length);
head[0] = 90;
list[0][0] = 89;
console.log(whole.toString(), head.toString(), list[0].toString());
}
run([Buffer.from('abcdefgh')]);

function copyOf(x) {
  return new FastBuffer(x);
}
const src = Buffer.from('copy');
const dup = copyOf(src);
dup[0] = 75;
console.log(src.toString(), dup.toString(), Buffer.isBuffer(dup));
console.log(copyOf(3).length, copyOf([65, 66]).toString());

function view(ab, off, len) {
  return new FastBuffer(ab, off, len);
}
function bad(b) {
  try {
    view(b.buffer, b.byteOffset, 1e9);
  } catch (e) {
    console.log(e.name);
  }
}
bad(src);
