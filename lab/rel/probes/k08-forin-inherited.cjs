function Base() {}
Base.prototype.INH = "p";
const e = new Base();
e.OWN = "o";
const seen = [];
for (const k in e) seen.push(k);
console.log(seen.join(","));
