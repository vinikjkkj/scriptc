// A class method whose JSDoc says {Duplex} is handed a net.Socket: the socket stays itself.
const net = require('net');
class W {
  /** @param {import('stream').Duplex} socket @param {Function} cb */
  handle(socket, cb) {
    socket.on('error', (e) => console.log('err', e.message));
    this.finish(socket, cb);
  }
  /** @param {import('stream').Duplex} socket */
  finish(socket, cb) {
    console.log(socket.readable, socket.writable);
    socket.write('hello');
    socket.end();
    cb(socket);
  }
}
const box = {};
const srv = net.createServer((c) => { box.c = c; new W().handle(box.c, (s) => console.log(s === box.c)); });
srv.listen(0, () => {
  const c = net.connect(srv.address().port, '127.0.0.1');
  c.on('data', (d) => console.log('got', String(d)));
  c.on('close', () => srv.close(() => console.log('done')));
});
