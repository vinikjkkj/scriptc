// A write past end() on a socket nobody listens to for 'error' is an uncaught exception, on a plain and on a TLS socket,
// with and without a write callback; the callback is called before it and 'close' still follows. A .cjs row: the fallback
// declarations a .ts row is checked against do not declare process.on('uncaughtException').
const fs = require('node:fs');
const net = require('node:net');
const tls = require('node:tls');

const key = fs.readFileSync('tests/fixtures/server/certs/localhost-key.pem');
const cert = fs.readFileSync('tests/fixtures/server/certs/localhost.pem');
const ca = fs.readFileSync('tests/fixtures/server/certs/ca.pem');

let done = () => {};
process.on('uncaughtException', (e, origin) => console.log('uncaught', e.name, e.code, e.message, origin));

function writeWith(s, label) {
  s.write('late', (e) => console.log(label, 'callback', e.code));
}

function run(label, secure, callback) {
  return /** @type {Promise<void>} */ (new Promise((resolve) => {
    const peer = (c) => {
      c.on('error', () => {});
      c.on('data', () => {});
    };
    const srv = secure ? tls.createServer({ key, cert }, peer) : net.createServer(peer);
    srv.listen(0, () => {
      const port = srv.address().port;
      const ready = () => {
        s.end();
        if (callback) writeWith(s, label);
        else s.write('late');
      };
      const s = secure ? tls.connect({ port, ca, host: 'localhost' }, ready) : net.connect(port, 'localhost', ready);
      s.on('finish', () => console.log(label, 'finish'));
      s.on('close', (hadError) => {
        console.log(label, 'close', hadError);
        srv.close(() => resolve());
      });
    });
  }));
}

async function main() {
  for (const secure of [false, true]) {
    for (const callback of [false, true]) {
      await run((secure ? 'tls' : 'net') + (callback ? ' callback' : ' plain'), secure, callback);
    }
  }
  console.log('done');
}

main();
