// The value of a chained write to a member the class never declares (ws's request and redirect paths).
'use strict';
class W { constructor() { this.a = 1; } }
/** @param {W} websocket */
function go(websocket, v) {
  let req;
  req = websocket._req = { n: v };
  console.log(req.n, websocket._req.n);
  req = websocket._req = null;
  console.log(req, websocket._req);
}
go(new W(), 1);
