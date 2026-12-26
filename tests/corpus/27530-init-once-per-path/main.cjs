// One module-init call per path: the case compares of a switch over a required object call its init once, and a
// call made only on one branch or on the right of && does not count for the code after it.
const Types = require('./types.cjs');
const Late = require('./late.cjs');
const Other = require('./other.cjs');

function code(t) {
  switch (t) {
    case Types.TINY:
      return 'tiny';
    case Types.SHORT:
    case Types.LONG:
      return 'num';
    default:
      return 'other';
  }
}
function maybe(t, early) {
  if (early) {
    console.log('early', t === Late.ONE);
  }
  console.log('after', t === Late.ONE);
}
function short(t, x) {
  const hit = x && t === Other.TWO;
  console.log('short', hit, t === Other.TWO);
}
function loop(t, n) {
  let hits = 0;
  for (let i = 0; i < n; i++) if (t === Types.LONG) hits++;
  console.log('loop', hits, t === Types.LONG);
}
const vals = JSON.parse('[0,1,2,3,4]');
console.log('start');
console.log(vals.map((v) => code(v)).join(' '));
maybe(vals[1], false);
maybe(vals[1], true);
short(vals[2], false);
short(vals[2], true);
loop(vals[3], 0);
loop(vals[3], 2);
