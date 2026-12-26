// An element read of a Buffer field that is undefined until a frame arrives:
// the bytes read in place, and Node's TypeError before the first one.
class R {
  constructor() { this._mask = undefined; this._masked = false; this._b = [Buffer.from([1, 0, 2, 3])]; this._n = 0; }
  consume(n) {
    this._n += n;
    if (n === this._b[0].length) return this._b.shift();
    return Buffer.allocUnsafe(n);
  }
  getMask() { this._mask = this.consume(4); }
  run() {
    if (this._masked || (this._mask[0] | this._mask[1] | this._mask[2] | this._mask[3]) !== 0) console.log('unmask', this._mask.length, this._mask[0]);
  }
}
const r = new R();
r.getMask();
r.run();
const s = new R();
try { s.run(); } catch (e) { console.log(e.name, e.message); }
