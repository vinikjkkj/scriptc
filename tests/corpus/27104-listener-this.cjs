// A function listener is called with its emitter as `this` (emitters, streams, once, named and inline).
const { PassThrough } = require('stream');
const EventEmitter = require('events');

const kSeen = Symbol('seen');

function onData(chunk) {
  this[kSeen] += chunk.length;
  console.log('data', this === stream, this[kSeen]);
}
function onEnd() {
  console.log('end', this === stream);
}
const stream = new PassThrough();
stream[kSeen] = 0;
stream.on('data', onData);
stream.on('end', onEnd);

const emitter = new EventEmitter();
function first(value) {
  console.log('first', this === emitter, value);
  this.removeListener('x', first);
  this.emit('y', value + 1);
}
emitter.on('x', first).on('y', function (value) {
  console.log('second', this === emitter, value, this.listenerCount('x'));
});
emitter.once('z', function () {
  console.log('once', this === emitter);
});
emitter.emit('x', 1);
emitter.emit('x', 5);
emitter.emit('z');
emitter.emit('z');

class Counter extends EventEmitter {}
const counter = new Counter();
counter.on('tick', function () {
  console.log('subclass', this === counter, this.eventNames().join(','));
});
counter.emit('tick');

stream.write('ab');
stream.end('cde');
