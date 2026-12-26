// An 'error' on the socket http hands to 'upgrade' reaches the program's
// listeners, on both ends. Node takes its own listeners off the socket at the
// upgrade.
'use strict';
const http = require('http');

function scenario(name, drive) {
  return new Promise((done) => {
    const server = http.createServer();
    let accepted;
    server.on('upgrade', (req, socket) => {
      accepted = socket;
      socket.on('data', () => {});
      socket.on('end', () => socket.end());
      socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
    });
    server.listen(0, '127.0.0.1', () => {
      const req = http.request({
        port: server.address().port,
        host: '127.0.0.1',
        headers: { Connection: 'Upgrade', Upgrade: 'websocket' },
      });
      req.on('upgrade', (res, socket) => {
        socket.on('data', () => {});
        drive(socket, accepted);
        setTimeout(() => {
          socket.destroy();
          accepted.destroy();
          server.close(() => {
            console.log(name, 'done');
            done(undefined);
          });
        }, 50);
      });
      req.end();
    });
  });
}

function listen(socket, side) {
  socket.on('error', (e) => console.log(side, 'on', e.message));
  socket.once('error', (e) => console.log(side, 'once', e.message));
  socket.prependListener('error', (e) => console.log(side, 'first', e.message));
  socket.on('close', (hadError) => console.log(side, 'close', hadError));
}

async function main() {
  await scenario('client-destroy', (client) => {
    listen(client, 'client');
    client.destroy(new Error('from the client'));
  });
  await scenario('accepted-destroy', (client, accepted) => {
    listen(accepted, 'accepted');
    accepted.destroy(new Error('from the server'));
  });
}

main();
