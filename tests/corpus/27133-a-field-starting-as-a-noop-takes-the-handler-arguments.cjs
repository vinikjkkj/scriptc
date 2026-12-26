const NOOP = () => {};
let n = 0;
function next() { n++; return new Error('e' + n); }
class Sender {
  constructor() { this.onerror = NOOP; }
}
function fail(sender) { sender.onerror(next()); }
const s = new Sender();
fail(s);
s.onerror = (e) => console.log('got', e.message);
fail(s);
console.log(n);
