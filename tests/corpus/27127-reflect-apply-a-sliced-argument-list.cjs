// A queue of `[method, ...args]` run through Reflect.apply with `params.slice(1)`.
class Sender {
  constructor() {
    this._queue = [];
    this.sent = 0;
  }
  enqueue(params) {
    this._queue.push(params);
  }
  send(data, cb) {
    this.sent++;
    console.log('send', data, this.sent);
    cb();
  }
  dequeue() {
    while (this._queue.length) {
      const params = this._queue.shift();
      Reflect.apply(params[0], this, params.slice(1));
    }
  }
}
const s = new Sender();
let done = 0;
s.enqueue([s.send, 'x', () => done++]);
s.enqueue([
  function (a, b) {
    console.log(a, b, this === s);
  },
  2,
]);
s.enqueue([s.send, 'y', () => done++]);
s.dequeue();
console.log(done, s.sent, s._queue.length);
