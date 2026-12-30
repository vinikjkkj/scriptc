import { a, more } from "./exjs-lib.js";
more();
a.push({ v: 3 });
console.log(a.length, JSON.stringify(a));
