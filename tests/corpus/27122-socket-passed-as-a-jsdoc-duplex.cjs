// A net.Socket passed where JSDoc says {Duplex} (or a server where it says {EventEmitter}) stays itself.
const net = require('net');
const { Duplex } = require('stream');
/** @param {Duplex} socket */
function handshake(socket) {
  socket.on('error', (e) => console.log('err', e.message));
  console.log(socket.readable, socket.writable);
  socket.write('hello');
  socket.end();
}
const srv = net.createServer((c) => handshake(c));
srv.listen(0, () => {
  const c = net.connect(srv.address().port, '127.0.0.1');
  c.on('data', (d) => console.log('got', String(d)));
  c.on('close', () => srv.close(() => console.log('done')));
});
