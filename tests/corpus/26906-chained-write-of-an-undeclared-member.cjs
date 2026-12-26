// `a = obj.k = value` where the class never declares `k` (ws: `req = websocket._req = request(opts)`).
'use strict';
class W {
  constructor() {
    this.a = 1;
  }
}
function make(n) {
  return { n };
}
/** @param {W} w */
function go(w) {
  let req;
  let tag;
  req = w._req = make(1);
  req.n += 1;
  console.log(req.n, w._req.n);
  tag = w._tag = 'first';
  console.log(tag, w._tag);
  req = w._req = null;
  console.log(req, w._req, w.a);
}
go(new W());
