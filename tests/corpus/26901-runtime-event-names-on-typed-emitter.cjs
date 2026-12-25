// Event names known only at run time on an emitter the compiler types: on, once, listeners, removeListener, listenerCount.
'use strict';
const { EventEmitter } = require('events');
const names = ['open', 'close'];
class T extends EventEmitter {
  add(type, h) { this.on(type, h); return this.listeners(type).length; }
  probe(type) { for (const l of this.listeners(type)) return typeof l; return 'none'; }
  del(type) { for (const l of this.listeners(type)) { this.removeListener(type, l); break; } return this.listenerCount(type); }
}
const t = new T();
const h = () => console.log('open!');
console.log(t.add('open', h));
t.emit('open');
console.log(t.probe('open'), t.probe('nothing'));
console.log(t.del('open'));
names.forEach((n) => { t.once(n, () => console.log('once', n)); });
t.emit('open'); t.emit('open');
t.emit('close');

// The EventTarget mixin shape: methods of a plain object grafted on a prototype, names passed straight through.
const mixin = {
  /** @param {String} type @param {Function} handler */
  listen(type, handler) { this.on(type, handler); },
  /** @param {String} type @param {Function} handler */
  unlisten(type, handler) {
    for (const l of this.listeners(type)) if (l === handler) { this.removeListener(type, l); break; }
  },
};
class S extends EventEmitter {}
S.prototype.listen = mixin.listen;
S.prototype.unlisten = mixin.unlisten;
const s = new S();
const g = (v) => console.log('data', v);
s.listen('data', g);
s.emit('data', 1);
console.log(s.listenerCount('data'));
s.unlisten('data', g);
console.log(s.emit('data', 2), s.listenerCount('data'));
