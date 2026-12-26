// write(chunk, cb) where the chunk is a string or a Buffer only at run time (ws's sender).
const { PassThrough } = require('stream');
const out = new PassThrough();
let got = '';
out.on('data', (d) => (got += d));
out.on('end', () => console.log(got));
/**
 * @param {import('stream').Duplex} socket
 * @param {(Buffer|String)} first
 * @param {(Buffer|String)} second
 */
function send(socket, first, second) {
  socket.cork();
  socket.write(first);
  socket.write(second, () => console.log('written'));
  socket.uncork();
  socket.write(first, 'utf8', () => console.log('again'));
}
send(out, Buffer.from('head:'), 'body;');
send(out, 'tail:', Buffer.from('end'));
out.end();
