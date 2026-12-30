Set.prototype.has = () => false;
const s = new Set([1]);
console.log(s.has(1), Number.isSafeInteger(1));
Number.isSafeInteger = () => false;
console.log(Number.isSafeInteger(1));
