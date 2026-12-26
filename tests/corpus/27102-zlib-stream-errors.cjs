// node:zlib stream failures: codes, errno, messages, dictionaries, trailing bytes and gzip members.
const zlib = require('zlib');

/** @param {import('zlib').Inflate} stream */
function watch(name, stream, input, next) {
  let text = '';
  stream.on('data', (chunk) => (text += chunk.toString()));
  stream.on('error', (e) => console.log(name, 'error', e.code, e.errno, e.message));
  stream.on('end', () => console.log(name, 'end', text, stream.bytesWritten));
  stream.on('close', next);
  stream.end(input, () => console.log(name, 'end callback'));
}

const junk = Buffer.from('zz');
const zlibbed = Buffer.concat([zlib.deflateSync(Buffer.from('hi')), junk]);
const gzipped = zlib.gzipSync(Buffer.from('a'));

function run(i) {
  if (i === 0) watch('bad block', zlib.createInflateRaw(), Buffer.from([0xff, 0xff, 0xff, 0xff]), () => run(1));
  else if (i === 1) watch('truncated', zlib.createInflateRaw(), zlib.deflateRawSync(Buffer.from('truncated input')).subarray(0, 4), () => run(2));
  else if (i === 2) watch('empty', zlib.createInflateRaw(), Buffer.alloc(0), () => run(3));
  else if (i === 3) watch('junk ignored', zlib.createInflate(), zlibbed, () => run(4));
  else if (i === 4) watch('junk rejected', zlib.createInflate({ rejectGarbageAfterEnd: true }), zlibbed, () => run(5));
  else if (i === 5) watch('two members', zlib.createGunzip(), Buffer.concat([gzipped, zlib.gzipSync(Buffer.from('b'))]), () => run(6));
  else if (i === 6) watch('member junk', zlib.createGunzip(), Buffer.concat([gzipped, junk]), () => run(7));
  else if (i === 7) watch('member zeros', zlib.createUnzip(), Buffer.concat([gzipped, Buffer.alloc(3)]), () => run(8));
  else if (i === 8) watch('need dictionary', zlib.createInflate(), Buffer.from('78bb0620021fabcb00', 'hex'), () => run(9));
  else dictionary();
}

function dictionary() {
  const words = Buffer.from('the quick brown fox');
  const deflate = zlib.createDeflateRaw({ dictionary: words });
  const out = [];
  deflate.on('data', (chunk) => out.push(chunk));
  deflate.on('end', () => {
    const inflate = zlib.createInflateRaw({ dictionary: words });
    let text = '';
    inflate.on('data', (chunk) => (text += chunk.toString()));
    inflate.on('end', () => {
      console.log('dictionary', text);
      listeners();
    });
    inflate.end(Buffer.concat(out));
  });
  deflate.end('quick brown fox, the quick fox');
}

// The members reached through `this` inside a listener, and reset() between two streams of one object.
function listeners() {
  const inflate = zlib.createInflateRaw();
  const first = zlib.deflateRawSync(Buffer.from('first'));
  let seen = '';
  inflate.on('data', function (chunk) {
    seen += chunk.toString();
    this.reset();
  });
  inflate.write(first, () => {
    inflate.write(zlib.deflateRawSync(Buffer.from(' second')), () => {
      console.log('reset', seen);
      inflate.close();
      console.log('destroyed', inflate.destroyed);
    });
  });
}

run(0);
