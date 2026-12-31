'use strict';
let asked = 0;
Object.defineProperty(Object.prototype, '', { configurable: true, get() { asked++; return 5; } });
Object.defineProperty(Object.prototype, 'w,x', { configurable: true, get() { asked++; return 6; } });
const objs = [{ a: 1 }, { a: 2 }];
for (let i = 0; i < objs.length; i++) console.log('read', objs[i][''], objs[i]['w,x'], asked);
