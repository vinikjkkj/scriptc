const EventEmitter = require('events');

// Two roots disagree on what 'close' carries; every other name they share. A registration on an unknown receiver
// takes the root's own row for 'close' and the common one for the rest, and coerces a non-string name once.
class Frame extends EventEmitter {
  finish() {
    this.emit('close', 1006, Buffer.from('gone'));
    this.emit('data-ready', 'frame');
    this.emit('note', 1);
  }
}

class Server extends EventEmitter {
  finish() {
    this.emit('close');
    this.emit('data-ready', 'server');
    this.emit('note', 2);
  }
}

let coerced = 0;
const named = {
  toString() {
    coerced += 1;
    return 'note';
  },
};

function listen(target, label) {
  target.on('close', (code, reason) => console.log(label, 'close', code, String(reason)));
  target.on('data-ready', (from) => console.log(label, 'ready', from));
  target.prependListener('data-ready', (from) => console.log(label, 'ready first', from));
  target.once('note', (n) => console.log(label, 'note once', n));
  target.prependOnceListener('note', (n) => console.log(label, 'note first', n));
  target.on(named, (n) => console.log(label, 'note by object', n));
  target.on('never-emitted', () => console.log(label, 'unreachable'));
  console.log(label, 'coerced', coerced, target.listenerCount('note'), target.listenerCount('never-emitted'));
}

const frame = new Frame();
const server = new Server();
const held = [frame, server];
listen(held[0], 'frame');
listen(held[1], 'server');
frame.finish();
server.finish();
frame.finish();
