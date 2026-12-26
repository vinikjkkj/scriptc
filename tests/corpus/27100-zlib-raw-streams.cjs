// node:zlib raw streams driven the way ws drives them: state under symbol keys, flush callbacks, reset and close.
const zlib = require('zlib');

const kTotal = Symbol('total');
const kBuffers = Symbol('buffers');
const kOwner = Symbol('owner');

function onData(chunk) {
  this[kBuffers].push(chunk);
  this[kTotal] += chunk.length;
}

class Codec {
  constructor(options) {
    this._options = options || {};
    this._deflate = null;
    this._inflate = null;
  }

  compress(data, fin, callback) {
    if (!this._deflate) {
      this._deflate = zlib.createDeflateRaw({ ...this._options.zlibDeflateOptions, windowBits: 15 });
      this._deflate[kTotal] = 0;
      this._deflate[kBuffers] = [];
      this._deflate.on('data', onData);
    }
    this._deflate.write(data);
    this._deflate.flush(zlib.Z_SYNC_FLUSH, () => {
      const out = Buffer.concat(this._deflate[kBuffers], this._deflate[kTotal]);
      this._deflate[kTotal] = 0;
      this._deflate[kBuffers] = [];
      if (fin) this._deflate.reset();
      callback(out);
    });
  }

  decompress(data, callback) {
    if (!this._inflate) {
      this._inflate = zlib.createInflateRaw({ windowBits: 15 });
      this._inflate[kOwner] = this;
      this._inflate[kTotal] = 0;
      this._inflate[kBuffers] = [];
      this._inflate.on('data', onData);
    }
    this._inflate.write(data);
    this._inflate.flush(() => {
      const out = Buffer.concat(this._inflate[kBuffers], this._inflate[kTotal]);
      console.log('endEmitted', this._inflate._readableState.endEmitted, this._inflate[kOwner] === this);
      this._inflate[kTotal] = 0;
      this._inflate[kBuffers] = [];
      callback(out);
    });
  }

  close() {
    this._deflate.close();
    this._inflate.close();
    this._deflate = null;
    this._inflate = null;
  }
}

const codec = new Codec({});
const messages = ['hello', 'hello hello hello', 'x'.repeat(40000), ''];

function step(i) {
  if (i === messages.length) {
    codec.close();
    console.log('closed');
    return;
  }
  const text = messages[i];
  codec.compress(Buffer.from(text), i % 2 === 1, (packed) => {
    console.log('tail', packed.slice(packed.length - 4).toString('hex'), packed.length < text.length + 20);
    codec.decompress(packed, (plain) => {
      console.log(i, plain.length, plain.toString() === text);
      step(i + 1);
    });
  });
}

process.nextTick(() => console.log('tick'));
step(0);
Promise.resolve().then(() => console.log('micro'));
console.log('sync');
