function has(x, k) { return x.has(k); }
Set.prototype.has = function (k) { return "replaced " + k; };
console.log(String(has(new Set(["a"]), "a")));
