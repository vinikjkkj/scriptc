const u = (x) => JSON.parse('[0]').map(function () { return x; })[0];
const list = u([]);
for (let i = 0; i < 751; i++) list.push(u(i % 3 === 0 ? 'abc' : i % 3 === 1 ? 7 : null));
let effects = 0;
Object.defineProperty(list, '501', { get: function () { effects++; return u('got'); }, enumerable: true });
console.log(list.length, list[500], list[501], list[502], effects);
