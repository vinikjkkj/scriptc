const u = (x) => JSON.parse('[0]').map(function () { return x; })[0];
const list = u([1, 2, 3]);
Object.defineProperty(list, '1', { value: 'v', writable: true, enumerable: true, configurable: true });
Object.defineProperty(list, 2, { value: 'w' });
console.log(list.length, list[0], list[1], list[2], JSON.stringify(list));
Object.defineProperty(list, '4', { value: 'z', enumerable: true });
console.log(list.length, list[3], list[4], JSON.stringify(list));
