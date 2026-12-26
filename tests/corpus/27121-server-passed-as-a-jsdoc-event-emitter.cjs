// A server passed where JSDoc says {EventEmitter} stays the server: listeners registered and removed by run-time name,
// 'upgrade' included.
const http = require('http'), net = require('net');
/** @param {import('events').EventEmitter} server @param {Object.<String, Function>} map */
function addListeners(server, map) {
  for (const event of Object.keys(map)) server.on(event, map[event]);
  return function removeListeners() {
    for (const event of Object.keys(map)) server.removeListener(event, map[event]);
  };
}
function start(options) {
  const srv = options.server || http.createServer((q, r) => r.end('ok'));
  const state = {};
  state.off = addListeners(srv, {
    listening: () => console.log('listening'),
    error: (e) => console.log('error', e.code),
    upgrade: (req, socket, head) => {
      console.log('upgrade', req.url, head.length, socket.writable, req.headers.upgrade);
      socket.end('HTTP/1.1 101 Switching Protocols\r\nUpgrade: x\r\nConnection: Upgrade\r\n\r\n');
      console.log(srv.listenerCount('upgrade'));
      state.off();
      console.log(srv.listenerCount("upgrade"), srv.listenerCount("error"));
      srv.close(() => console.log('done'));
    },
  });
  srv.listen(0, () => {
    const c = net.connect(srv.address().port, '127.0.0.1');
    c.on('data', (d) => console.log('client', String(d).split('\r\n')[0]));
    c.write('GET /ws HTTP/1.1\r\nHost: x\r\nUpgrade: x\r\nConnection: Upgrade\r\n\r\nhi');
  });
}
start(JSON.parse(process.argv[9] || '{}'));
