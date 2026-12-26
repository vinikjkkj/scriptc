// Socket and stream methods read as values: the guard shapes database drivers
// use, listeners that are methods, call/apply/bind, a program's own property
// over a method, and the state objects.
'use strict';
const net = require('net');
const stream = require('stream');

function box(o) {
  return o.s || o;
}

function surface(label, o) {
  console.log(label, typeof o.cork, typeof o.uncork, typeof o.destroy, typeof o.on, typeof o.pipe, typeof o.setNoDelay);
  console.log(label, 'cork' in o, '_writableState' in o, 'nope' in o, o.write === o.write, o.on === o.addListener);
  o.cork && o.cork();
  console.log(label, 'corked', o.writableCorked);
  o.uncork && o.uncork();
  console.log(label, 'corked', o.writableCorked);
}

const server = net.createServer((conn) => {
  const c = box({ s: conn });
  let got = '';
  c.on('data', (d) => (got += d));
  c.on('end', () => {
    console.log('server got', got);
    c.end();
    server.close();
  });
  c.once('finish', c.destroy);
  c.on('close', () => console.log('server close', c.destroyed, c._writableState.finished, c._readableState.endEmitted));
});

server.listen(0, '127.0.0.1', () => {
  const s = box({ s: net.connect(server.address().port, '127.0.0.1') });
  surface('socket', s);
  s.on('connect', () => {
    const state = s._writableState;
    console.log('state', state.ended, state.finished, state.errorEmitted, state.length);
    const write = s.write;
    write.call(s, 'call ');
    write.apply(s, ['apply ']);
    s.write.bind(s)('bind ');
    s.write = function (chunk) {
      console.log('wrapped', chunk);
      return write.call(this, chunk + '! ');
    };
    s.write('own');
    console.log(s.write !== write);
    delete s.write;
    console.log(s.write === write);
    s.write('plain');
    const end = s.end.bind(s);
    end();
    console.log('state', state.ended, state.ending, s._readableState.ended);
  });
  s.on('data', () => {});
  s.on('close', () => console.log('client close', s.destroyed));

  const p = box({ s: new stream.PassThrough() });
  surface.call(null, 'stream', p);
  const pw = p.write;
  p.write = function (chunk) {
    console.log('stream wrapped', chunk);
    return pw.call(this, chunk);
  };
  p.on('data', (d) => console.log('stream data', String(d)));
  p.write('a');
  delete p.write;
  console.log(p.write === pw, p._writableState.ended, p._readableState.objectMode);
  p.once('finish', p.destroy);
  p.end();
  console.log(p._writableState.ended);
  p.on('close', () => console.log('stream close', p.destroyed));
});
