const proto = {};
Object.defineProperty(proto, "vis", { get() { return 1; }, enumerable: true, configurable: true });
const o = Object.create(proto);
o.own = 0;
const seen = [];
for (const k in o) seen.push(k);
console.log(seen.join(","));
