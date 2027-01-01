// backlogcore's modules as rows: writes one directory per case under argv[2]
const fs = require('fs')
const head = `"use strict";
function Writer() { this.len = 0; }
Writer.create = function () { return new Writer(); };
Writer.prototype.reset = function () { this.len = 0; return this; };
Writer.prototype.uint32 = function (v) { this.len += v; return this; };
Writer.prototype.finish = function () { return this.len; };
var Msg = {};
Msg.encode = function (m, w) {
  w || (w = (Writer._shared || (Writer._shared = Writer.create())).reset());
  if (m.id != null) w.uint32(m.id);
  return w;
};
module.exports.Msg = Msg;
`
const fn = (body) => `module.exports.reach = function () { ${body} };`
const cases = {
  'a-private': '', 'a-shared': fn('return Writer._shared;'), 'a-create': fn('return Writer.create;'),
  'a-proto': 'module.exports.proto = Writer.prototype;', 'a-returned': fn('return Writer;'), 'a-instance': 'module.exports.one = new Writer();',
  'a-factory': 'module.exports.mk = function () { return new Writer(); };', 'a-createalias': 'module.exports.mk = Writer.create;',
  'a-localalias': fn('var a = Writer; return a;'), 'a-destructure': fn('var { create } = Writer; return create;'),
  'a-binddefault': fn('var { x = Writer } = {}; return x;'), 'a-latewrite': 'var g; function set() { g = Writer; } ' + fn('set(); return g;'),
  'a-assignvalue': 'var g; ' + fn('return (g = Writer);'), 'a-ctorkey': 'var o = {}; o.constructor = Writer; module.exports.o = o;',
  'a-exportskey': fn('var o = {}; o.exports = Writer; return o.exports;'), 'a-callofnamer': 'function a() { return Writer; } ' + fn('return a();'),
  'a-thisstatic': 'Writer.self = function () { return this; }; ' + fn('return Writer.self();'),
  'a-subclass': 'function BW() { Writer.call(this); } BW.prototype = Object.create(Writer.prototype); BW.prototype.constructor = BW; module.exports.BW = BW;',
  'a-toplevel': 'globalThis.LEAK = Writer;', 'a-topclass': 'module.exports.S = class extends Writer {};',
  'a-defineget': "Object.defineProperty(module.exports, 'w', { enumerable: true, get: function () { return Writer; } });",
  'a-litgetter': 'module.exports.o = { get w() { return Writer; } };', 'a-evalname': fn("return eval('Writer');"),
}
for (const [name, extra] of Object.entries(cases)) {
  const d = `${process.argv[2]}/${name}`
  fs.mkdirSync(`${d}/lib`, { recursive: true })
  fs.writeFileSync(`${d}/tsconfig.json`, '{ "compilerOptions": { "target": "ES2020", "module": "CommonJS", "moduleResolution": "Node", "strict": true, "lib": ["ES2020", "dom"] } }\n')
  fs.writeFileSync(`${d}/lib/package.json`, '{ "name": "l", "private": true }\n')
  fs.writeFileSync(`${d}/lib/index.d.ts`, 'export declare const Msg: any\n')
  fs.writeFileSync(`${d}/main.ts`, "import { Msg } from './lib'\nconsole.log(Msg.encode({ id: 1 }).finish())\n")
  fs.writeFileSync(`${d}/lib/index.js`, head + extra + '\n')
}
