'use strict';
const dep_1 = require('./dep.cjs');
let n = 0;
class E {}
const d = new E();
const c0 = new E();
function arg() { n++; return n; }
function id(x) { return x; }
function attempt(name, fn) {
  try { console.log(name, fn()); } catch (e) { console.log(name, e.name, e.message); }
}
function forms(label) {
  console.log(label, typeof dep_1.C, typeof dep_1.D, typeof dep_1.f);
  console.log(dep_1.C === undefined, dep_1.D !== undefined);
  attempt('new', () => new dep_1.C().hi());
  attempt('newarg', () => new dep_1.C(arg()).hi());
  attempt('proto', () => dep_1.C.prototype.hi.call(c0));
  attempt('inst', () => d instanceof dep_1.C);
  attempt('newD', () => typeof new dep_1.D());
  attempt('call', () => dep_1.f(arg()));
  attempt('comma', () => (0, dep_1.f)(arg()));
  console.log('args evaluated', n);
};
exports.probe = function probe(label) {
  forms(label);
  console.log(label);
  attempt('stmt', () => { dep_1.f(1); return 'ran'; });
  attempt('arg', () => id(new dep_1.C()).hi());
  attempt('return', () => { return dep_1.f(2); });
  attempt('cond', () => { if (new dep_1.C()) return 'yes'; return 'no'; });
  attempt('init', () => { const v = dep_1.f(3); return v; });
  attempt('template', () => `t ${dep_1.f(4)}`);
  attempt('binary', () => 'b' + dep_1.f(5));
  attempt('concise', () => dep_1.f(6));
  attempt('object', () => ({ k: dep_1.f(7) }).k);
  attempt('array', () => [dep_1.f(8)][0]);
  attempt('ternary', () => label ? dep_1.f(9) : '');
  attempt('logical', () => label && dep_1.f(10));
  attempt('assign', () => { let v; v = dep_1.f(11); return v; });
  attempt('nested', () => dep_1.f(dep_1.f(12)));
  attempt('throwarg', () => { throw new dep_1.C(); });
  attempt('newchain', () => new dep_1.C().hi());
  attempt('proto', () => dep_1.C.prototype.hi.call(null));
};
