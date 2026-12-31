const o = { n: 1 };
new Function("x", "x.n = 2")(o);
console.log(o.n);
