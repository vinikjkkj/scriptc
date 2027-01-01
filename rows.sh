# rows.sh <wt>: one small module per verdict; each prints its CALLTREE report
set -u
cli=$PWD/$1/packages/cli/dist/main.js
rm -rf /tmp/ct; mkdir -p /tmp/ct ${DUMP:-/tmp/dump}
mk() { # name, extra-in-encode, decode-tail, top-level
  d=/tmp/ct/$1; mkdir -p $d/lib
  printf '%s\n' '{ "compilerOptions": { "target": "ES2020", "module": "CommonJS", "moduleResolution": "Node", "strict": true, "lib": ["ES2020", "dom"] } }' > $d/tsconfig.json
  printf '%s\n' '{ "name": "l", "private": true }' > $d/lib/package.json
  printf '%s\n' 'export declare const Msg: any' > $d/lib/index.d.ts
  printf '%s\n' "import { Msg } from './lib'" 'console.log(Msg.encode({ a: 1 }).finish(), Msg.decode(new Uint8Array([7])).a)' > $d/main.ts
  cat > $d/lib/index.js <<JS
"use strict";
function W() { this.len = 0; this.last = null }
function Op(v) { this.v = v; this.next = null }
W.create = function () { return new W() };
W.prototype.put = function (v) { var o = new Op(v); this.last = o; this.len += o.v; return this };
W.prototype.finish = function () { return this.len };
function R(b) { this.buf = b; this.pos = 0 }
R.create = function (b) { return new R(b) };
R.prototype.u = function () { return this.buf[this.pos++] };
$4
var Msg = {};
Msg.encode = function (m, t) { t || (t = W.create()); t.put(m.a); $2; return t };
Msg.decode = function (e) { e instanceof R || (e = R.create(e)); var o = {}; o.a = e.u(); $3; return o };
module.exports.Msg = Msg;
JS
}
mk closes 'void 0' 'void 0' ''
mk stored 'm.w = t' 'm0 = e' 'var m0;'
mk returned 'void 0' 'return e' ''
mk captured 'var f = function () { return t.len }; f()' 'void 0' ''
mk unknown 'm.cb(t)' 'Math.abs(e)' ''
mk computed 't[m.k] = 1' 'void 0' ''
mk conditional 'void 0' 'void 0' 'if (Math.random() > 2) W.prototype.put = function () { return this };'
mk thrown 'if (m.bad) throw t' 'void 0' ''
mk named 'void 0' 'void 0' 'module.exports.W = W;'
mk leaked 'void 0' 'void 0' 'var box = {}; module.exports.box = box; box.w = W;'
mk handed 'void 0' 'void 0' 'module.exports.get = function () { return 0 || W; };'
mk arrowed 'void 0' 'void 0' 'module.exports.get = () => W;'
mk onproto 'void 0' 'void 0' 'function M() {} M.prototype.w = function () { return W }; module.exports.M = M;'
# planted escapes of the decoded record through syntax the record walk does not name
mk wcase 'void 0' 'switch (1) { case (m0 = e, 1): break }' 'var m0; module.exports.leak = function () { return typeof m0 };'
mk wclass 'void 0' 'class K { m() { return e } }; m0 = K' 'var m0; module.exports.leak = function () { return typeof m0 };'
mk wtagged 'void 0' 'tag`${e}`' 'var m0; module.exports.leak = function () { return typeof m0 }; function tag(s, v) { m0 = v }'
mk wsetter 'void 0' 'e.k = 1' 'var m0; module.exports.leak = function () { return typeof m0 }; Object.defineProperty(R.prototype, "k", { set: function (v) { m0 = this } });'
mk wargs 'void 0' 'keep(e)' 'var m0; module.exports.leak = function () { return typeof m0 }; function keep(a) { m0 = arguments[0] }'
mk wplain 'void 0' 'm0 = e' 'var m0; module.exports.leak = function () { return typeof m0 };'
chain='W.prototype.f0 = function () { return this };'
for i in $(seq 1 70); do chain="$chain W.prototype.f$i = function () { return this.f$((i-1))() };"; done
mk size 't.f70()' 'void 0' "$chain"
node "$(dirname "$0")/attack.cjs" /tmp/ct
for d in /tmp/ct/*/; do
  v=$(basename $d); cd $d
  echo "ROW $v node=$(node -e "var l = require('./lib/index.js'); if (l.leak) { l.Msg.decode(new Uint8Array([7])); console.log('kept', l.leak()) } else console.log('ok')" 2>&1 | tail -1)"
  SCRIPTC_CALLTREE_DUMP=${DUMP:-/tmp/dump}/$v SCRIPTC_CALLTREE=report node $cli build main.ts --provenance-sources --backend c -o a.bin > b.log 2>&1; rc=$?
  grep -a '^CALLTREE' b.log | cut -c1-900
  echo "ROWBUILD $v rc=$rc $(grep -a -m1 -o 'error SC.*\|Error.*' b.log | cut -c1-200)"
  if [ $v = closes ] || [ $v = a-private ]; then for w in idiom-return member-write return; do SCRIPTC_CALLTREE_WITHOUT=$w SCRIPTC_CALLTREE=report node $cli build main.ts --provenance-sources --backend c -o w.bin 2>&1 | grep -a '^CALLTREE root' | sed "s/^/WITHOUT $w /" | cut -c1-400; done; fi
  if [ $v = closes ]; then SCRIPTC_CALLTREE= node $cli build main.ts --provenance-sources --backend c --keep-c -o off.bin >/dev/null 2>&1; find . -name '*.c' -newer b.log | head -1 >/dev/null; ./a.bin; ./off.bin; fi
done
