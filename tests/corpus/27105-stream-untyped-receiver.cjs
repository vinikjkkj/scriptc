// Runtime streams and a net.Socket reached through untyped JavaScript parameters: their members work as in Node.
const { PassThrough, Writable, Duplex } = require('stream');
const net = require('net');
function watch(s) {
  s.on('data', (c) => console.log('data', c.length, String(c)));
  s.on('end', () => console.log('end', s.readableEnded, s.writableEnded, s.destroyed));
  s.on('finish', () => console.log('finish', s.writableFinished));
  console.log(s.write('a'), s.write('6263', 'hex', () => console.log('written')), s.writable, s.readable);
  s.end('d', () => console.log('cb'));
  console.log(s.writableEnded, s.writableLength >= 0, s.writableHighWaterMark > 0, typeof s.writableCorked);
}
function other(s) {
  s.cork();
  s.write(Buffer.from('xy'));
  console.log(s.writableCorked);
  s.uncork();
  s.on('error', (e) => console.log('error', e.message));
  s.on('close', () => console.log('close', s.destroyed, s.closed));
  s.pause();
  console.log(s.isPaused());
  s.resume();
  s.destroy(new Error('boom'));
}
function piped(a, b) {
  b.setEncoding('utf8');
  b.on('data', (c) => console.log('piped', c));
  a.pipe(b);
  a.end('through');
}
function socket(sock, server) {
  sock.setNoDelay();
  sock.on('data', (c) => {
    console.log('sock data', String(c));
    sock.end(() => console.log('sock ended'));
    server.close();
  });
  sock.write('hello', () => console.log('sock written'));
}
watch(new PassThrough());
setTimeout(() => {
  other(new PassThrough());
  setTimeout(() => {
    piped(new PassThrough(), new PassThrough());
    setTimeout(() => {
      const server = net.createServer((c) => c.pipe(c));
      server.listen(0, () => {
        const client = net.connect(server.address().port, '127.0.0.1', () => socket(client, server));
      });
    }, 20);
  }, 20);
}, 20);
