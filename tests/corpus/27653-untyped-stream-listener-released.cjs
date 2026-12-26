// A 'data' or 'error' listener registered through an untyped receiver is held by a runtime adapter; releasing it (once that
// fired, removeListener, the stream closing) must run cleanly on every kind of stream.
'use strict';
const net = require('net');
const http = require('http');
const { PassThrough } = require('stream');

function any(o) {
  return o.s || o;
}

function removed(label, s) {
  const onData = (c) => console.log(label, 'removed data fired', String(c));
  const onError = (e) => console.log(label, 'removed error fired', e.message);
  for (let i = 0; i < 3; i++) {
    s.on('data', onData);
    s.addListener('error', onError);
    s.prependListener('error', onError);
    s.removeListener('data', onData);
    s.off('error', onError);
    s.removeListener('error', onError);
  }
  console.log(label, 'left', s.listenerCount('data'), s.listenerCount('error'));
}

function stream(done) {
  const p = any({ s: new PassThrough() });
  removed('stream', p);
  p.once('data', (c) => console.log('stream once data', String(c)));
  p.once('error', (e) => console.log('stream once error', e.message));
  p.on('close', () => {
    console.log('stream close', p.listenerCount('data'), p.listenerCount('error'));
    done();
  });
  p.write('a');
  p.destroy(new Error('boom'));
}

function socket(done) {
  const server = net.createServer((conn) => {
    const c = any({ s: conn });
    removed('server socket', c);
    c.prependOnceListener('data', (d) => {
      console.log('server once data', String(d));
      c.end('pong');
    });
    c.on('error', (e) => console.log('server error', e.message));
    c.on('close', () => server.close());
  });
  server.listen(0, '127.0.0.1', () => {
    const s = any({ s: net.connect(server.address().port, '127.0.0.1') });
    removed('client socket', s);
    let got = '';
    s.on('data', (d) => (got += d));
    s.once('error', (e) => console.log('client error', e.message));
    s.on('close', () => {
      console.log('client got', got);
      removed('closed socket', s);
      done();
    });
    s.write('ping');
  });
}

function message(done) {
  const server = http.createServer((req, res) => {
    res.end('body');
  });
  server.listen(0, '127.0.0.1', () => {
    http.get({ host: '127.0.0.1', port: server.address().port, agent: false }, (res) => {
      const r = any({ s: res });
      let got = '';
      r.on('data', (d) => (got += d));
      r.once('error', (e) => console.log('response error', e.message));
      r.on('end', () => {
        console.log('response got', got);
        server.close(done);
      });
    });
  });
}

stream(() => socket(() => message(() => console.log('done'))));
