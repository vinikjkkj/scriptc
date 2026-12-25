var o = { n: 7, t(s, v) { return s[0] + (this.n + v); } };
var p = JSON.parse('{"a":1}');
p.t = o.t;
p.n = 1;
console.log(p.t`x${2}`);
