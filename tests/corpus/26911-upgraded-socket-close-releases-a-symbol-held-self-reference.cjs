// The same as row 26910 over the two sockets ws really holds: the one http.request hands to 'upgrade' and the one
// http.Server does (half-open on the server side, so 'end' answers with end(), as ws's socketOnEnd does).
'use strict';
const http = require('http');
const kOwner = Symbol('owner');
const RESET = ['ECONNRESET', 'EPIPE', 'ECONNABORTED'];

const logs = {};
function track(s, name) {
  const log = (logs[name] = []);
  s[kOwner] = { socket: s, log };
  s.on('data', () => {});
  s.on('end', () => {
    log.push('end');
    s.end();
  });
  s.on('error', (e) => log.push('error:' + (RESET.includes(e.code) ? 'gone' : e.message)));
  s.on('close', function onClose(hadError) {
    const owner = this[kOwner];
    owner.log.push('close:' + hadError);
    this[kOwner] = undefined;
  });
}

// One upgraded connection; `drive` gets both ends once both exist, and the scenario is over when both have closed.
function scenario(name, drive) {
  return new Promise((done) => {
    let client;
    let accepted;
    let left = 2;
    let finished = false;
    const server = http.createServer();
    const finish = () => {
      if (finished) return;
      finished = true;
      setTimeout(() => {
        for (const side of ['client', 'accepted']) {
          const s = side === 'client' ? client : accepted;
          console.log(name, side, logs[name + ':' + side].join(' '), s[kOwner] === undefined ? 'released' : 'HELD');
        }
        done(undefined);
      }, 20);
    };
    const closed = () => {
      if (--left === 0) server.close(finish);
    };
    let ready = 0;
    const both = () => {
      if (++ready === 2) drive(client, accepted, server, finish);
    };
    server.on('upgrade', (req, socket) => {
      accepted = socket;
      track(socket, name + ':accepted');
      socket.on('close', closed);
      socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
      both();
    });
    server.listen(0, '127.0.0.1', () => {
      const req = http.request({
        port: server.address().port,
        host: '127.0.0.1',
        headers: { Connection: 'Upgrade', Upgrade: 'websocket' },
      });
      req.on('upgrade', (res, socket) => {
        client = socket;
        track(socket, name + ':client');
        socket.on('close', closed);
        both();
      });
      req.end();
    });
  });
}

async function main() {
  await scenario('end', (c) => c.end());
  await scenario('peer-end', (c, a) => a.end());
  await scenario('reset-by-client', (c) => c.resetAndDestroy());
  await scenario('reset-by-server', (c, a) => a.resetAndDestroy());
  await scenario('write-after-peer-gone', (c, a) => {
    a.resetAndDestroy();
    c.write('x');
  });
  await scenario('destroy', (c) => c.destroy());
  await scenario('accepted-destroy', (c, a) => a.destroy());
  await scenario('destroy-with-error', (c) => c.destroy(new Error('boom')));
  await scenario('accepted-destroy-with-error', (c, a) => a.destroy(new Error('boom')));
  await scenario('destroy-pending-write', (c) => {
    c.write(Buffer.alloc(8 * 1024 * 1024));
    c.destroy();
  });
  await scenario('accepted-destroy-pending-write', (c, a) => {
    a.write(Buffer.alloc(8 * 1024 * 1024));
    a.destroy();
  });
  await scenario('server-close-first', (c, a, server, finish) => {
    server.close(finish);
    setTimeout(() => a.destroy(), 10);
  });
}

main();
