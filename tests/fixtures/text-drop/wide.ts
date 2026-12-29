// Runs code from many places (JSON, regex, dates, sort, a hash) before its first idle, so the drop has much text to return.
import { createHash } from "node:crypto";

console.log(JSON.stringify(JSON.parse('{"a":[1,2,3]}')));
console.log("ab-123".replace(/(\d+)/, "<$1>"));
console.log(new Date(0).toISOString());
console.log([3, 1, 2].sort((a, b) => a - b).join(","));
console.log(createHash("sha256").update("hello").digest("hex").slice(0, 16));
let n = 0;
const t = setInterval(() => {
  n++;
  if (n === 3) {
    clearInterval(t);
    console.log("wide", n);
  }
}, 50);
