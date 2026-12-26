// `__proto__: null` beside other members removes the prototype and is no member of the object.
const bare = { __proto__: null, k: 1 };
console.log(Object.keys(bare).join(), JSON.stringify(bare), bare.k, Object.getPrototypeOf(bare) === null);
const one: number = 1;
const frozen = Object.freeze({ __proto__: null, one, two: 2 });
console.log(Object.keys(frozen).join(), Object.getPrototypeOf(frozen) === null, frozen.two);
function empty(): unknown {
  return { __proto__: null };
}
console.log(Object.keys(empty() as object).length, Object.getPrototypeOf(empty() as object) === null);
