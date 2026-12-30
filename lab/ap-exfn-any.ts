import { a } from "./ex3-lib.ts";
function spill(x: any): void { x.push({ v: 9 }); }
spill(a);
console.log(a.length, JSON.stringify(a));
