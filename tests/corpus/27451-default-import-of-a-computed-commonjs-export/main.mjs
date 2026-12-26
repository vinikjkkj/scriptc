// The default import of a CommonJS module is its module.exports (Node's rule), whatever builds that value: a
// forwarding `module.exports = require(..)`, a factory call, a chain of both (the shape of the `debug` package).
import f from "./cv.cjs";
import g from "./re.cjs";
import createDebug from "./idx.cjs";
const a = f;
console.log(a === f, typeof f, f("z"), g(2), g.n);
f.extra = 5;
console.log(f.extra, a.extra);
createDebug.on = true;
console.log(createDebug.on, createDebug.enabled("x"));
const { n } = f;
console.log(n, Object.keys(f).join(), [1, 2].map(f).join());
function use(h) { return h("u"); }
console.log(use(f), use.call(null, g));
