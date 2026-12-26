// `request(opts)` where `opts` is an object put together at run time, the way ws builds its handshake: the module function picked at run time,
// createConnection dialling with that same object, and the same call without createConnection.
const http = require('http');
const https = require('https');
const net = require('net');

function netConnect(options) {
  options.path = options.socketPath;
  return net.connect(options);
}

function build(address, opts) {
  opts.headers = { 'X-Kind': 'probe' };
  opts.method = 'GET';
  opts.defaultPort = 80;
  opts.port = address;
  opts.host = '127.0.0.1';
  opts.path = '/a?b=1';
  return opts;
}

const server = http.createServer((req, res) => {
  // Node's global agent keeps its connection alive and there is no such pool here: the Connection header is not printed.
  console.log('server', req.method, req.url, String(req.headers.host).replace(/:\d+$/, ':P'), req.headers['x-kind'],
    req.headers.authorization || '-');
  res.end('ok ' + req.url);
});
server.on('upgrade', (req, socket) => {
  console.log('server upgrade', req.url, req.headers.upgrade, req.headers.connection);
  socket.end('HTTP/1.1 101 Switching Protocols\r\nUpgrade: probe\r\nConnection: Upgrade\r\n\r\ndone');
});

server.listen(0, '127.0.0.1', () => {
  const port = server.address().port;
  const secure = process.argv.length > 99;
  const request = secure ? https.request : http.request;
  const steps = [
    (next) => {
      const opts = build(port, {});
      opts.createConnection = opts.createConnection || netConnect;
      const req = request(opts);
      req.on('response', (res) => {
        let body = '';
        res.on('data', (d) => (body += d));
        res.on('end', () => {
          console.log('dialled', res.statusCode, body);
          next();
        });
      });
      req.end();
    },
    (next) => {
      const opts = build(port, { auth: 'u:p' });
      const req = request(opts, (res) => {
        let body = '';
        res.on('data', (d) => (body += d));
        res.on('end', () => {
          console.log('no dialer', res.statusCode, body);
          next();
        });
      });
      req.end();
    },
    (next) => {
      const opts = build(port, {});
      opts.createConnection = netConnect;
      opts.headers = { Connection: 'Upgrade', Upgrade: 'probe' };
      const req = request(opts);
      req.on('upgrade', (res, socket, head) => {
        console.log('client upgrade', res.statusCode, res.headers.upgrade);
        let rest = head.toString();
        socket.on('data', (d) => (rest += d));
        socket.on('end', () => {
          console.log('after upgrade', rest);
          socket.end();
          next();
        });
      });
      req.end();
    },
    (next) => {
      const opts = build(1, {});
      opts.createConnection = netConnect;
      const req = request(opts);
      req.on('error', (e) => {
        console.log('refused', e.code);
        next();
      });
      req.end();
    },
  ];
  let i = 0;
  const run = () => {
    if (i < steps.length) steps[i++](run);
    else server.close();
  };
  run();
});
