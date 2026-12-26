const EventEmitter = require('events');
class W extends EventEmitter {
  constructor(x) {
    super();
    this._bufferedAmount = 0;
    this._socket = null;
    if (x) this._bufferedAmount = undefined;
  }
  get bufferedAmount() { return this._bufferedAmount; }
}
/** @param {W} w */
function after(w, data) {
  const length = data.length;
  w._bufferedAmount += length;
}
const w = new W(false);
w.on('x', (d) => after(w, d));
w.emit('x', 'abc');
console.log(w.bufferedAmount);
