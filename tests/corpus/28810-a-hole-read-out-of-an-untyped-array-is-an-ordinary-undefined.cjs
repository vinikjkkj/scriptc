// A hole read out of an untyped array is the value undefined: what takes it holds a property of its own. Every way a value
// leaves a slot, and the array methods that keep or fill holes, beside Node.
'use strict';

function make() {
  const a = JSON.parse('[1,2,3,4]');
  delete a[1];
  return a;
}

const fresh = (text) => JSON.parse(text);

function show(label, r) {
  const seen = [];
  r.forEach((v, i) => seen.push(i));
  console.log(label, r.length, 1 in r, Object.keys(r).join(','), seen.join(','), JSON.stringify(r), r);
}

class Held {
  value = 0;
}

// unshift keeps what it is given, so each way of reading the hole shows by itself
function read(label, value) {
  const u = fresh('[0]');
  u.unshift(value);
  console.log(label, 0 in u, Object.keys(u).join(','));
}

function paths(a) {
  const names = fresh('["1"]');
  const proxy = new Proxy(a, {});
  for (let i = 1; i < 2; i++) read('by number', a[i]);
  read('by name', a[names[0]]);
  read('reflect', Reflect.get(a, names[0]));
  read('proxy by name', proxy[names[0]]);
  for (let i = 1; i < 2; i++) read('proxy by number', proxy[i]);
}

function byNumber(a) {
  for (let i = 1; i < 2; i++) {
    const b = fresh('[0,0]');
    b[1] = a[i];
    show('index into a slot', b);
    const o = fresh('{}');
    o.x = a[i];
    console.log('index into a member', 'x' in o, Object.keys(o).join(','), o);
    show('index into a literal', [a[i], a[i]]);
    const literal = { y: a[i] };
    console.log('index into an object literal', 'y' in literal, JSON.stringify(Object.keys(literal)), literal);
    const pushed = fresh('[]');
    pushed.push(a[i]);
    pushed.unshift(a[i]);
    show('index into push', pushed);
    const front = fresh('[0]');
    front.unshift(a[i]);
    show('index into unshift', front);
    const spliced = fresh('[0]');
    spliced.splice(0, 0, a[i]);
    show('index into splice', spliced);
    const filled = fresh('[0,0]');
    filled.fill(a[i]);
    show('index into fill', filled);
    show('index into with', fresh('[0,0]').with(1, a[i]));
    show('index into a callback result', fresh('[0,0]').map(() => a[i]));
    takes(a[i], a[i]);
    const held = new Held();
    held.value = a[i];
    console.log('index into a field', 'value' in held, Object.keys(held).join(','), held);
    const grown = fresh('[]');
    grown[1] = a[i];
    show('index past the end', grown);
  }
}

function byName(a) {
  const b = fresh('[0,0]');
  b[1] = a['1'];
  show('name', b);
  const names = fresh('["1","3"]');
  for (let k = 0; k < names.length; k++) {
    b[1] = a[names[k]];
    show('name in a variable', b);
  }
  b[1] = Reflect.get(a, '1');
  show('reflect', b);
  const proxy = new Proxy(a, {});
  b[1] = proxy['1'];
  show('proxy by name', b);
  b[1] = proxy[1];
  show('proxy by number', b);
  b[1] = a.at(1);
  show('at', b);
}

function walked(a) {
  const out = fresh('[]');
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
  show('sort with', make().sort((x, y) => x - y));
  show('toSorted with', a.toSorted((x, y) => x - y));
  show('flatMap of holes', a.flatMap(() => make()));
  show('toReversed', a.toReversed());
  show('toSorted', a.toSorted());
  show('toSpliced', a.toSpliced(3, 1));
  show('with', a.with(0, 9));
  show('copyWithin', make().copyWithin(0, 1, 3));
  show('flat', a.flat());
  show('flatMap', a.flatMap((v) => [v]));
  show('map', a.map((v) => v));
  show('filter', a.filter(() => true));
  show('clone', structuredClone(a));
  show('values', Object.values(a));
}

function found(a) {
  const b = fresh('[0,0]');
  b[1] = a.find((v) => v === undefined);
  show('find', b);
  b[1] = a.findLast((v) => v === undefined);
  show('findLast', b);
  const c = fresh('[]');
  a.some((v, i) => { c[i] = v; return false; });
  show('some', c);
  console.log('includes', a.includes(undefined), a.indexOf(undefined), a.join('|'));
}

paths(make());
byNumber(make());
byName(make());
walked(make());
takes(...make());
copied(make());
found(make());
