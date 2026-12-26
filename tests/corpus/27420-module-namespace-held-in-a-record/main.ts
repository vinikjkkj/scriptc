import { v6, math } from "./idx.ts";
console.log(v6.helpers.escapeHtml("<a"), v6.helpers.span("x"), v6.helpers.span("y", 2), v6.helpers.group("g", 3).join());
console.log(Object.keys(v6.helpers).join(), v6.helpers === v6.helpers);
console.log(math.plain.twice(4), math.plain.half(4));
