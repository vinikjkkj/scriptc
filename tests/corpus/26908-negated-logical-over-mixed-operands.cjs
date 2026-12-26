// `!!(a || b)` where the two sides have different types (ws's `!!(req.socket.authorized || req.socket.encrypted)`).
'use strict';
let ran = 0;
function side(v) {
  ran++;
  return v;
}
function secure(req) {
  return !!(req.socket.authorized || req.socket.encrypted);
}
function both(a, b) {
  console.log(!!(side(a) || side(b)), !(side(a) && side(b)), ran);
}
both(undefined, undefined);
both(true, undefined);
both(undefined, 'yes');
both(0, '');
both(null, 1);
const sock = { authorized: undefined, encrypted: true };
console.log(!!(sock.authorized || sock.encrypted), !(sock.encrypted && sock.authorized));
console.log(secure({ socket: {} }), secure({ socket: { encrypted: true } }));
