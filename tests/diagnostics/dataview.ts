// The DataView fences: the bigint getters outside Number(...), and a
// constructor over something that isn't a typed array's `.buffer`.

const buf = new Uint8Array(8);
const view = new DataView(buf.buffer);

// bigint values have no representation — only Number(view.getBigUint64(...)).
const big = view.getBigUint64(0);

// The constructor wants a typed array's own '.buffer'.
const ab = new ArrayBuffer(8);
const direct = new DataView(ab);
