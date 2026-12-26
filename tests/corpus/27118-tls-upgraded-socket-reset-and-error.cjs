// Over TLS: resetAndDestroy() throws as Node's does, and destroy(err) on the
// upgraded socket reaches its 'error' listeners.
const CERT = `-----BEGIN CERTIFICATE-----
MIIB0jCCAXigAwIBAgIUQ5nO7P8omev2Wtrf+4VkXVcHca8wCgYIKoZIzj0EAwIw
GzEZMBcGA1UEAwwQdHNuYXRpdmUgdGVzdCBDQTAgFw0yNjA3MTYyMDM3MDhaGA8y
MTI2MDYyMjIwMzcwOFowFDESMBAGA1UEAwwJbG9jYWxob3N0MFkwEwYHKoZIzj0C
AQYIKoZIzj0DAQcDQgAE+Q5kA/xmP5NAsE5Iry7b3M6+2R+EDlMjYYAfGy8tY+Bm
1NbM/MS8rX5FWa5axU0LtFgID7zztcQs9kF18ACXrKOBnjCBmzAJBgNVHRMEAjAA
MAsGA1UdDwQEAwIFoDATBgNVHSUEDDAKBggrBgEFBQcDATAsBgNVHREEJTAjggls
b2NhbGhvc3SHBH8AAAGHEAAAAAAAAAAAAAAAAAAAAAEwHQYDVR0OBBYEFEd3Olw5
l3MYObGKBheMvKX+obJeMB8GA1UdIwQYMBaAFPshJbeBgppdQm5lhrY6sPogFlsF
MAoGCCqGSM49BAMCA0gAMEUCIQCP7PdVl7Ypk341DahJ0clD8EyY20r3s2qgXI+l
56OBTwIga88H3XE/9nagiF1pNHG6LtP6cnykORufpW8/KKi9hm8=
-----END CERTIFICATE-----`;
const KEY = `-----BEGIN EC PRIVATE KEY-----
MHcCAQEEIBRbyFqnFoJ1Ptp+e85J1kZdfXOgZC3AVhuknG4vCdFHoAoGCCqGSM49
AwEHoUQDQgAE+Q5kA/xmP5NAsE5Iry7b3M6+2R+EDlMjYYAfGy8tY+Bm1NbM/MS8
rX5FWa5axU0LtFgID7zztcQs9kF18ACXrA==
-----END EC PRIVATE KEY-----`;
const https = require('https');
function box(o) { return o.s || o; }
function listen(socket, side) {
  socket.on('error', (e) => console.log(side, 'error', e.code === 'ECONNRESET' || e.code === 'ECONNABORTED' || e.code === 'EPIPE' ? 'gone' : e.message));
  socket.on('close', (h) => console.log(side, 'close', h));
}
function scenario(name, drive) {
  return new Promise((done) => {
    const server = https.createServer({ key: KEY, cert: CERT }, () => {});
    let accepted;
    server.on('upgrade', (req, socket) => {
      accepted = box({ s: socket });
      listen(accepted, name + ':accepted');
      accepted.on('data', () => {});
      accepted.on('end', () => accepted.end());
      accepted.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
    });
    server.listen(0, '127.0.0.1', () => {
      const req = https.request({ port: server.address().port, host: '127.0.0.1', rejectUnauthorized: false, headers: { Connection: 'Upgrade', Upgrade: 'websocket' } });
      req.on('upgrade', (res, raw) => {
        const socket = box({ s: raw });
        listen(socket, name + ':client');
        socket.on('data', () => {});
        console.log(name, typeof socket.cork, typeof socket.getPeerCertificate, socket.encrypted, socket._writableState.finished);
        drive(socket, accepted);
        setTimeout(() => { socket.destroy(); accepted.destroy(); server.close(() => done(undefined)); }, 100);
      });
      req.end();
    });
  });
}
async function main() {
  await scenario('reset', (c) => { try { c.resetAndDestroy(); } catch (e) { console.log("threw", e.code, e.message); } });
  await scenario('server-destroy', (c, a) => a.destroy(new Error('from server')));
}
main();
