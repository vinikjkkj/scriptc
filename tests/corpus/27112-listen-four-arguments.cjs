// server.listen(port, host, backlog, callback) over values known only at run
// time: nullish host, backlog and callback, a numeric port string, a bound
// host, and Node's own refusals of a bad port.
const http = require('http');
const net = require('net');

function open(options, callback, create) {
  options = { port: null, host: null, backlog: null, ...options };
  const server = create();
  server.listen(options.port, options.host, options.backlog, callback);
  return server;
}

const makeHttp = () => http.createServer((req, res) => res.end('ok'));
const makeNet = () => net.createServer((socket) => socket.end());

function step(label, options, create, next, withCallback) {
  const report = () => {
    const address = server.address();
    console.log(label, address.address, address.family, address.port > 0);
    server.close(() => next());
  };
  const server = open(options, withCallback ? report : undefined, create);
  if (!withCallback) server.on('listening', report);
}

const steps = [
  (next) => step('defaults', { port: 0 }, makeHttp, next, true),
  (next) => step('numeric string', { port: '0' }, makeNet, next, true),
  (next) => step('host', { port: 0, host: '127.0.0.1', backlog: 16 }, makeHttp, next, true),
  (next) => step('no callback', { port: 0, host: undefined, backlog: undefined }, makeNet, next, false),
  (next) => step('null port', { port: null }, makeNet, next, true),
  (next) => {
    for (const port of [99999, -1, 1.5, ' ', '70000', true]) {
      try {
        open({ port }, undefined, makeNet);
        console.log('no error', port);
      } catch (error) {
        console.log(error.name, error.code, error.message);
      }
    }
    next();
  },
  (next) => {
    const server = net.createServer();
    const back = server.listen(0, '127.0.0.1', 5, () => {
      console.log('literal arguments', back === server, server.address().address);
      server.close(() => next());
    });
  },
];

function run(i) {
  if (i < steps.length) steps[i](() => run(i + 1));
  else console.log('done');
}
run(0);
