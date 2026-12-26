// `request(opts)` over TLS with ws's dialer (tls.connect over the same options object), and through the options' own agent.
const fs = require('fs');
const http = require('http');
const https = require('https');
const net = require('net');
const tls = require('tls');

const dir = 'tests/fixtures/server/certs/';
const pem = (n) => fs.readFileSync(dir + n, 'utf8');

function tlsConnect(options) {
  options.path = undefined;
  if (!options.servername && options.servername !== '') options.servername = net.isIP(options.host) ? '' : options.host;
  return tls.connect(options);
}

function fill(address, opts) {
  opts.method = 'GET';
  opts.port = address;
  opts.host = 'localhost';
  opts.path = '/s';
  return opts;
}

class Tagged extends http.Agent {
  createConnection(options, cb) {
    console.log('agent dials', options.host, options.path === null || options.path === undefined ? '-' : options.path);
    options.path = undefined;
    return net.connect(options, cb);
  }
}

function read(res, done) {
  let body = '';
  res.on('data', (d) => (body += d));
  res.on('end', () => done(res.statusCode + ' ' + body));
}

const handler = (req, res) => res.end('ok ' + req.url);
const secureServer = https.createServer({ cert: pem('localhost.pem'), key: pem('localhost-key.pem') }, handler);
const plainServer = http.createServer(handler);

secureServer.listen(0, () => {
  plainServer.listen(0, () => {
    const secure = process.argv.length < 99;
    const request = secure ? https.request : http.request;
    const opts = fill(secureServer.address().port, { ca: pem('ca.pem') });
    opts.createConnection = tlsConnect;
    const req = request(opts);
    req.on('response', (res) =>
      read(res, (line) => {
        console.log('tls dialer', line, opts.servername === undefined ? 'copy' : opts.servername);
        const next = fill(secureServer.address().port, { ca: pem('ca.pem') });
        https.request(next, (r) =>
          read(r, (l) => {
            console.log('tls default', l);
            const last = fill(plainServer.address().port, { agent: new Tagged() });
            http.request(last, (p) =>
              read(p, (m) => {
                console.log('own agent', m);
                secureServer.close();
                plainServer.close();
              }),
            ).end();
          }),
        ).end();
      }),
    );
    req.on('error', (e) => console.log('error', e.message));
    req.end();
  });
});
