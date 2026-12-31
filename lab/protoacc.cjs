'use strict';
let asked = 0;
Object.defineProperty(Object.prototype, 'foo', { configurable: true, get() { asked++; return 5; } });
const o = { a: 1 };
console.log('literal', o.foo, o['foo'], 'foo' in o, asked);
const p = JSON.parse('{"a":1}');
console.log('parsed', p.foo, p['foo'], 'foo' in p, asked);
