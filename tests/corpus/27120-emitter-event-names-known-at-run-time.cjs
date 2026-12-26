// on, once, prependListener, removeListener, listenerCount and listeners with an event name that is only a string at run
// time: listeners registered and emitted by literal name keep working beside them, `this` is the emitter and each
// function keeps its identity.
const { EventEmitter } = require('events');
const kListener = Symbol('kListener');

class Target extends EventEmitter {
  addEventListener(type, handler) {
    for (const listener of this.listeners(type)) {
      if (listener[kListener] === handler) return false;
    }
    const wrapper = function onEvent(value) {
      handler.call(this, value);
    };
    wrapper[kListener] = handler;
    this.on(type, wrapper);
    return true;
  }

  removeEventListener(type, handler) {
    for (const listener of this.listeners(type)) {
      if (listener[kListener] === handler) {
        this.removeListener(type, listener);
        break;
      }
    }
  }

  only(type, handler) {
    return this.once(type, handler).prependListener(type, () => console.log('first of', type)).listenerCount(type);
  }
}

const target = new Target();
target.on('message', (value) => console.log('literal', value));
const handler = function (value) {
  console.log('handler', value, this === target);
};

for (const type of [process.argv[9] || 'message', process.argv[9] || 'close']) {
  console.log(target.addEventListener(type, handler), target.addEventListener(type, handler));
  console.log(target.listenerCount(type));
  target.emit('message', 1);
  target.emit('close', 2);
  target.removeEventListener(type, handler);
  console.log(target.listenerCount(type));
}
console.log(target.only(process.argv[9] || 'done', handler));
target.emit('done', 3);
target.emit('done', 4);
