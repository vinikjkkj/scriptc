// ws keeps its WebSocket under a symbol key of the net.Socket and clears it in 'close' (websocket.js socketOnClose):
// that cycle is only broken if every way a connection can end emits 'close', once, on both ends.
'use strict';
const net = require('net');
const kOwner = Symbol('owner');
const RESET = ['ECONNRESET', 'EPIPE', 'ECONNABORTED'];

const logs = {};
function track(s, name) {
  const log = (logs[name] = []);
  s[kOwner] = { socket: s, log };
  s.on('data', () => {});
  s.on('end', () => log.push('end'));
  s.on('error', (e) => log.push('error:' + (RESET.includes(e.code) ? 'gone' : e.message)));
  s.on('close', function onClose(hadError) {
    const owner = this[kOwner];
    owner.log.push('close:' + hadError);
    this[kOwner] = undefined;
  });
}

// Runs one connection; `drive` gets both ends once both exist, and the scenario is over when both have closed.
function scenario(name, drive) {
  return new Promise((done) => {
    let client;
    let accepted;
    let left = 2;
    const closed = () => {
      if (--left === 0) server.close(finish);
    };
    let finished = false;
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
    let ready = 0;
    const both = () => {
      if (++ready === 2) drive(client, accepted, server, finish);
    };
    const server = net.createServer((s) => {
      accepted = s;
      track(s, name + ':accepted');
      s.on('close', closed);
      both();
    });
    server.listen(0, '127.0.0.1', () => {
      client = net.connect({ port: server.address().port, host: '127.0.0.1' }, both);
      track(client, name + ':client');
      client.on('close', closed);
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
