// A string method on a `string | undefined` / `string | null` property, unchecked in JavaScript: the string's method, or Node's TypeError.
/** @typedef {{ u?: string, w: string | null }} R */
/** @param {R} r */
function show(r) {
  try {
    console.log(r.u.indexOf('b'), r.u.slice(1));
  } catch (e) {
    console.log(e.constructor.name, e.message);
  }
  try {
    console.log(r.w.toUpperCase());
  } catch (e) {
    console.log(e.constructor.name, e.message);
  }
}
/** @type {R} */
const a = { u: 'abc', w: 'x' };
/** @type {R} */
const b = { w: null };
show(a);
show(b);
