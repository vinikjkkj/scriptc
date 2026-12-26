// Three spellings that define an ordinary own member named __proto__ and leave the prototype alone: computed, shorthand and
// method. None is the prototype setter.
'use strict';
const computed = { ["__proto__"]: 1, a: 2 };
console.log(Object.keys(computed).join(), Object.getPrototypeOf(computed) === Object.prototype);
const __proto__ = 3;
const short = { __proto__, b: 4 };
console.log(Object.keys(short).join(), Object.getPrototypeOf(short) === Object.prototype);
const method = {
  __proto__() {
    return 5;
  },
  c: 6,
};
console.log(Object.keys(method).join(), method.c);
