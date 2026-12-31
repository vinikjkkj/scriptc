// A hole read out of an untyped array is the value undefined: what takes it holds a property of its own. Every way a value
// leaves a slot, and the array methods that keep or fill holes, beside Node.
'use strict';

function make() {
  const a = [1, 2, 3, 4];
  delete a[1];
  return a;
}

function show(label, r) {
  const seen = [];
  r.forEach((v, i) => seen.push(i));
  console.log(label, r.length, 1 in r, Object.keys(r).join(','), seen.join(','), JSON.stringify(r), r);
}

function byNumber(a) {
  for (let i = 1; i < 2; i++) {
    const b = [0, 0];
    b[1] = a[i];
    show('index into a slot', b);
    const o = {};
    o.x = a[i];
    console.log('index into a member', 'x' in o, Object.keys(o).join(','), o);
    show('index into a literal', [a[i], a[i]]);
    const literal = { y: a[i] };
    console.log('index into an object literal', 'y' in literal, JSON.stringify(Object.keys(literal)), literal);
    const pushed = [];
    pushed.push(a[i]);
    pushed.unshift(a[i]);
    show('index into push', pushed);
    const grown = [];
    grown[1] = a[i];
    show('index past the end', grown);
  }
}

function byName(a) {
  const b = [0, 0];
  b[1] = a['1'];
  show('name', b);
  b[1] = a.at(1);
  show('at', b);
}

function walked(a) {
  const out = [];
  for (const v of a) out.push(v);
  show('for of', out);
  show('spread', [...a]);
  show('from', Array.from(a));
  const [first, second, ...rest] = a;
  show('pattern', [first, second]);
  show('pattern rest', rest);
}

function takes(...args) {
  show('arguments', args);
}

function copied(a) {
  show('concat', [].concat(a));
  show('concat receiver', a.concat([5]));
  show('slice', a.slice());
  show('splice out', make().splice(0, 3));
  show('reverse', make().reverse());
  show('sort', make().sort());
  show('toReversed', a.toReversed());
  show('toSorted', a.toSorted());
  show('toSpliced', a.toSpliced(3, 1));
  show('with', a.with(0, 9));
  show('copyWithin', make().copyWithin(0, 1, 3));
  show('flat', a.flat());
  show('flatMap', a.flatMap((v) => [v]));
  show('map', a.map((v) => v));
  show('filter', a.filter(() => true));
  show('assign', Object.assign([0, 0, 0, 0], a));
  show('clone', structuredClone(a));
  show('values', Object.values(a));
}

function found(a) {
  const b = [0, 0];
  b[1] = a.find((v) => v === undefined);
  show('find', b);
  b[1] = a.findLast((v) => v === undefined);
  show('findLast', b);
  const c = [];
  a.some((v, i) => { c[i] = v; return false; });
  show('some', c);
  console.log('includes', a.includes(undefined), a.indexOf(undefined), a.join('|'));
}

byNumber(make());
byName(make());
walked(make());
takes(...make());
copied(make());
found(make());
