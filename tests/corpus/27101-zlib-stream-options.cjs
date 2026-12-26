// node:zlib stream options and members: range errors, chunk boundaries, write callbacks, bytesWritten, params, close(cb).
const zlib = require('zlib');

function reject(options) {
  try {
    zlib.createInflateRaw(options);
    console.log('accepted');
  } catch (e) {
    console.log(e.name, e.code, e.message);
  }
}
reject({ windowBits: 20 });
reject({ windowBits: 'x' });
reject({ chunkSize: 1 });
reject({ level: 10 });
reject({ memLevel: 0 });
reject({ strategy: 9 });
reject({ flush: 9 });
reject({ finishFlush: -1 });
reject({ windowBits: undefined, level: NaN });

const data = Buffer.alloc(100000, 'abcdefgh');

const deflate = zlib.createDeflateRaw({ chunkSize: 64, level: 1 });
console.log(deflate.writableHighWaterMark > 0, deflate.readableHighWaterMark === deflate.writableHighWaterMark);
const packed = [];
deflate.on('data', (chunk) => packed.push(chunk));
deflate.on('end', () => {
  const all = Buffer.concat(packed);
  console.log('deflate end', packed.every((c) => c.length <= 64), packed.length > 1, deflate.bytesWritten);
  const inflate = zlib.createInflateRaw({ chunkSize: 100 });
  const sizes = [];
  let total = 0;
  inflate.on('data', (chunk) => {
    sizes.push(chunk.length);
    total += chunk.length;
  });
  inflate.on('end', () => {
    let largest = 0;
    for (const size of sizes) largest = size > largest ? size : largest;
    console.log('inflate end', total, sizes.length, largest, inflate.bytesWritten === all.length);
    params();
  });
  inflate.end(all);
});
deflate.write(data, () => console.log('written', deflate.bytesWritten));
deflate.params(9, zlib.Z_DEFAULT_STRATEGY, () => {
  console.log('params done', deflate.bytesWritten);
  deflate.end(data, () => console.log('end callback'));
});

function params() {
  const stream = zlib.createDeflate({ flush: zlib.Z_SYNC_FLUSH });
  const out = [];
  stream.on('data', (chunk) => out.push(chunk));
  stream.on('close', () => console.log('close event'));
  stream.write('abc', () => {
    console.log('sync-flush write', Buffer.concat(out).length > 0);
    stream.close(() => console.log('closed callback'));
    console.log(stream.destroyed);
    gzip();
  });
}

function gzip() {
  const gz = zlib.createGzip();
  const gun = zlib.createGunzip();
  let text = '';
  gun.on('data', (chunk) => (text += chunk.toString()));
  gun.on('end', () => console.log('gunzip', text));
  gz.pipe(gun);
  gz.write('one ');
  gz.flush(() => console.log('flushed'));
  gz.end('two');
}
