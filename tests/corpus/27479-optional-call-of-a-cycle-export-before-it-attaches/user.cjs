'use strict';
const dep_1 = require('./dep.cjs');
let n = 0;
function arg() { n++; return n; }
function ret() { return dep_1.f?.(arg()); }
exports.probe = function probe(label) {
  dep_1.f?.(arg());
  console.log('log', dep_1.f?.(arg()), dep_1.g?.(), dep_1.g?.().x, (0, dep_1.f)?.(arg()));
  const v = dep_1.f?.(arg());
  console.log('const', v, typeof v, v === undefined, dep_1.f?.(1) ?? 'd', dep_1.g?.().x || 'e', !dep_1.g?.());
  if (dep_1.f?.(2)) console.log('truthy'); else console.log('falsy');
  console.log('tpl', `${dep_1.f?.(3)}`, 'cat ' + dep_1.g?.().x);
  console.log('decl', ret());
  const arrow = () => dep_1.f?.(arg());
  console.log('arrow', arrow());
  const o = { a: dep_1.f?.(4) };
  console.log('obj', o, [dep_1.g?.().x]);
  console.log(label, 'args evaluated', n);
};
