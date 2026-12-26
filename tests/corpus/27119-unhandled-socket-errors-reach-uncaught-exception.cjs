// An 'error' that nothing listens for on a socket, a server, a request or a child process is an uncaught exception:
// process.on('uncaughtException') receives it, the loop goes on and 'close' still follows.
const net = require('net');
const http = require('http');
const cp = require('child_process');

const steps = [];
const next = () => {
  const step = steps.shift();
  if (step) step();
};

process.on('uncaughtException', (e, origin) => console.log('caught', e.code, e.message === 'plain' ? 'plain' : 'system', origin));
process.on('exit', (c) => console.log('exit', c));

steps.push(() => {
  const s = new net.Socket();
  s.on('close', () => {
    console.log('destroyed socket closed');
    next();
  });
  s.destroy(new Error('plain'));
});

steps.push(() => {
  const s = net.connect(1, '127.0.0.1');
  s.on('close', () => {
    console.log('refused socket closed');
    next();
  });
});

steps.push(() => {
  const r = http.request({ port: 1, host: '127.0.0.1' });
  r.on('close', () => {
    console.log('refused request closed');
    next();
  });
  r.end();
});

steps.push(() => {
  const first = net.createServer();
  first.listen(0, () => {
    const second = net.createServer();
    second.listen(first.address().port);
    setTimeout(() => {
      first.close(() => {
        console.log('first server closed');
        next();
      });
    }, 200);
  });
});

steps.push(() => {
  cp.spawn('no-such-program-for-scriptc', [], { stdio: 'ignore' });
  setTimeout(() => console.log('still running'), 200);
});

next();
