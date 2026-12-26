const EventEmitter = require('events');

class Frame extends EventEmitter {
  finish() {
    this.emit('close', 1006, Buffer.from('gone'));
  }
}

class Server extends EventEmitter {
  finish() {
    this.emit('close');
  }
}

const bare = new EventEmitter();
bare.on('close', () => console.log('bare closed'));
bare.emit('close');

function listen(target) {
  target.on('close', (code, reason) => console.log('close', code, String(reason)));
  target.once('close', (...args) => console.log('rest', args.length));
}

const frame = new Frame();
const server = new Server();
const held = [frame, server];
for (const target of held) listen(target);
frame.finish();
server.finish();
frame.finish();
