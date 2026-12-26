// ws's sender: a method kept in a queue as a value and called later.
export class Sender {
  constructor() {
    this.queue = [];
    this.sent = 0;
  }
  dispatch(bytes) {
    this.sent += bytes;
  }
  send(bytes) {
    this.queue.push([this.dispatch, bytes]);
  }
  method() {
    return this.queue[0][0];
  }
  flush() {
    for (const [run, bytes] of this.queue) Reflect.apply(run, this, [bytes]);
    this.queue.length = 0;
  }
}
