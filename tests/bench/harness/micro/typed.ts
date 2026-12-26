"use strict";
let sum = 0;
function use(a: number) { sum += a * 1; }
const n = Number(process.argv[2] || 100000000);
for (let i = 0; i < n; i++) use((i & 4095) + 100000);
console.log(sum);
