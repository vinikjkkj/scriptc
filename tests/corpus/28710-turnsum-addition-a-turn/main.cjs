'use strict';
// A loop that only adds: the turn-sum replay (SCRIPTC_TURNSUM=1) must print what Node prints.
let looked = 0;
/** A record of no declared shape: each one is an untyped object.
 * @param {any} x
 * @returns {any} */
function u(x) {
  return x;
}
function fill(records, n) {
  const all = new Array(n);
  for (let i = 0; i < n; i++) all[i] = records[i % records.length];
  return all;
}
function total(all, start) {
  let length = start;
  for (let i = 0; i < all.length; i++) {
    if (!all[i].isNull) {
      length += all[i].length;
    }
  }
  return length;
}
function counted(all) {
  let length = 14;
  for (let i = 0; i < all.length; i++) {
    const p = all[i];
    if (!p.isNull) length += p.length + 1;
  }
  return length;
}
function show(name, v) {
  console.log(name, typeof v, Object.is(v, -0) ? '-0' : String(v).slice(0, 120), looked);
}

const plain = [u({ isNull: false, length: 3 }), u({ isNull: true, length: 100 }), u({ isNull: false, length: 0.1 })];
show('plain', total(fill(plain, 200), 14));
show('counted', counted(fill(plain, 200)));

show('none-adds', total(fill([u({ isNull: true, length: 1 })], 100), -0));
show('minus-zero', total(fill([u({ isNull: false, length: -0 })], 100), -0));
show('nan', total(fill([u({ isNull: false, length: NaN }), u({ isNull: false, length: 1 })], 100), 1));
show('large', total(fill([u({ isNull: false, length: 0.1 }), u({ isNull: false, length: 9007199254740992 }), u({ isNull: false, length: 1 })], 99), 0));

const text = [u({ isNull: false, length: 2 }), u({ isNull: false, length: 'x' }), u({ isNull: false, length: 5 })];
show('string-addend', total(fill(text, 90), 0));
show('string-acc', total(fill(plain, 90), 'a'));

const getter = u({ isNull: false, get length() { looked++; return looked % 3; } });
show('getter', total(fill([u({ isNull: false, length: 1 }), getter], 100), 0));

const proxy = new Proxy(u({ isNull: false, length: 2 }), { get(t, k) { looked++; return t[k]; } });
show('proxy', total(fill([u({ isNull: false, length: 1 }), proxy], 100), 0));

const boxed = u({ isNull: false, length: u({ valueOf() { looked++; return 4; } }) });
show('valueOf', total(fill([u({ isNull: false, length: 1 }), boxed], 100), 0));

// the accumulator itself runs code, which changes a record
const moving = [u({ isNull: false, length: 1 }), u({ isNull: false, length: 2 })];
const start = u({ valueOf() { looked++; moving[0].length += 10; return 100; } });
show('object-acc', total(fill(moving, 100), start));

const changing = [u({ isNull: false, length: 7 }), u({ isNull: false, length: 8 })];
const kept = fill(changing, 100);
show('before', total(kept, 0));
changing[0].length = 70;
changing[1].isNull = true;
show('after', total(kept, 0));

show('short', total(fill(plain, 10), 14));
show('empty', total([], 14));
const sparse = fill(plain, 100);
sparse[80] = u({ isNull: false, length: 1000 });
show('one-other', total(sparse, 14));
