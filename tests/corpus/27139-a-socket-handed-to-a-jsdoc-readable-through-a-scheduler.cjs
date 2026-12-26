const net = require('net');

/**
 * @param {Readable} stream The readable stream
 */
function resume(stream) {
  stream.resume();
  console.log('resumed', typeof stream.pause);
}

const server = net.createServer((c) => {
  c.end('x');
});
server.listen(0, () => {
  const sock = net.connect(server.address().port, '127.0.0.1');
  sock.on('end', () => server.close());
  const holder = JSON.parse('{}');
  holder.s = sock;
  process.nextTick(resume, holder.s);
  setImmediate(resume, holder.s);
  setTimeout(resume, 1, holder.s);
});
