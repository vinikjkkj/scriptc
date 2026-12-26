// randomFillSync into a module-level variable the checker cannot type (ws's mask pool): the value's own storage is filled.
const { randomFillSync } = require('crypto');
let pool;
function fill() {
  if (pool === undefined) pool = Buffer.alloc(16);
  randomFillSync(pool, 0, 16);
  return pool;
}
function check(p) {
  console.log(p.length, p.some((v) => v !== 0));
  p.fill(0);
  fill();
  console.log(p.some((v) => v !== 0));
  p.fill(0);
  const r = randomFillSync(pool, 2, 8);
  console.log(r.length, p[0], p[1], p.some((v) => v !== 0));
  try { randomFillSync(pool, 20, 1); } catch (e) { console.log(e.name, e.code); }
  try { randomFillSync(pool, 8, 9); } catch (e) { console.log(e.name, e.message); }
}
check(fill());
