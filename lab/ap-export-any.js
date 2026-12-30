import { a, more } from "./exjs-lib.js";
more();
/** @param {any} x */
function spill(x) { x.push({ v: 9 }); }
spill(a);
console.log(a.length, JSON.stringify(a));
