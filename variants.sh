# variants.sh <wt>: hand-written shapes of the reduced crash, each Node / C / LLVM / C sanitized
set -u
cli=$PWD/$1/packages/cli/dist/main.js
rm -rf /tmp/v; mkdir -p /tmp/v
TSC='{ "compilerOptions": { "target": "ES2020", "module": "CommonJS", "moduleResolution": "Node", "strict": true, "lib": ["ES2020", "dom"] } }'
mk() { mkdir -p /tmp/v/$1; printf '%s\n' "$TSC" > /tmp/v/$1/tsconfig.json; printf '%s\n' '{ "name": "v", "private": true }' > /tmp/v/$1/package.json; cat > /tmp/v/$1/$2; }
dts() { printf 'export declare const waproto: any\n' > /tmp/v/$1/m.d.ts; printf "import { waproto } from './m'\nconsole.log('up', typeof waproto)\n" > /tmp/v/$1/main.ts; }
H='var o = Object.getOwnPropertyNames, r = (e, t) => function () { return t || (0, e[o(e)[0]])((t = { exports: {} }).exports, t), t.exports; }'
mk exact m.js <<'X'; dts exact
var e,t,n,o=Object.getOwnPropertyNames,r=(e,t)=>function(){return t||(0,e[o(e)[0]])((t={exports:{}}).exports,t),t.exports},k=r({"node_modules/protobufjs/src/roots.js"(e,t){}}),v=r({"node_modules/protobufjs/src/index-minimal.js"(e){var t=e;t.roots=k()}}),_=r({"node_modules/protobufjs/minimal.js"(e,t){t.exports=v()}})(),j=_.roots.default||(_.roots.default={});

;
;
;module.exports.waproto=j.waproto;
;

X
mk hoisted m.js <<'X'; dts hoisted
var e, t, n, o = Object.getOwnPropertyNames, r = (e, t) => function () { return t || (0, e[o(e)[0]])((t = { exports: {} }).exports, t), t.exports; }, k = r({ "a"(e, t) {} }), v = r({ "b"(e) { var t = e; t.roots = k() } }), _ = r({ "c"(e, t) { t.exports = v() } })();
module.exports.waproto = 1;
X
mk tail m.js <<'X'; dts tail
var o = Object.getOwnPropertyNames, r = (e, t) => function () { return t || (0, e[o(e)[0]])((t = { exports: {} }).exports, t), t.exports; }, k = r({ "a"(e, t) {} }), v = r({ "b"(e) { var t = e; t.roots = k() } }), _ = r({ "c"(e, t) { t.exports = v() } })(), j = _.roots.default || (_.roots.default = {});
module.exports.waproto = j.waproto;
X
mk both m.js <<'X'; dts both
var e, t, n, o = Object.getOwnPropertyNames, r = (e, t) => function () { return t || (0, e[o(e)[0]])((t = { exports: {} }).exports, t), t.exports; }, k = r({ "a"(e, t) {} }), v = r({ "b"(e) { var t = e; t.roots = k() } }), _ = r({ "c"(e, t) { t.exports = v() } })(), j = _.roots.default || (_.roots.default = {});
module.exports.waproto = j.waproto;
X
mk tail-one m.js <<'X'; dts tail-one
var o = Object.getOwnPropertyNames, r = (e, t) => function () { return t || (0, e[o(e)[0]])((t = { exports: {} }).exports, t), t.exports; }, k = r({ "a"(e, t) {} })(), j = k.d || (k.d = {});
module.exports.waproto = j.w;
X
mk nowrap-tail m.js <<'X'; dts nowrap-tail
var _ = (function () { var m = {}; return m })(), j = _.roots || (_.roots = {});
module.exports.waproto = j.w;
X
for d in /tmp/v/*/; do
  v=$(basename $d); cd $d
  n=$( [ -f m.js ] && node -e "require('./m.js'); console.log('ok')" 2>&1 | tail -1 || echo ts )
  for mode in prov; do
    flags=; [ $mode = prov ] && flags=--provenance-sources
    for be in c llvm san; do
      extra="--backend $be"; [ $be = san ] && extra="--backend c --sanitize"
      if node $cli build main.ts $extra $flags -o $be.bin > $be.log 2>&1; then
        timeout 30 ./$be.bin > $be.out 2> $be.err; rc=$?
        echo "VAR $v $mode $be node=$n rc=$rc out=$(head -c 60 $be.out | tr '\n' ' ') $(grep -a -m1 -o 'Sanitizer:.*\|cxa_atexit.*' $be.err) $(grep -a -m1 -o '#0 .*' $be.err | cut -c1-90)"
      else echo "VAR $v $mode $be BUILDFAIL $(grep -a -m1 -o 'error SC.*' $be.log | cut -c1-140)"; fi
    done
  done
  if [ $v = exact ]; then
    SCRIPTC_PROF_CFLAGS=-g node $cli build main.ts --backend c --sanitize --provenance-sources --keep-c -o k.bin > k.log 2>&1; ./k.bin > k.out 2> k.err
    grep -a '^ *#[0-9]' k.err | head -5 | sed 's/^/STACK /'
    f=$(find . -name 'main.c' -o -name 'k.c' | head -1); [ -n "$f" ] || f=$(find . -name '*.c' ! -name '*.icu.c' | head -1)
    n=$(grep -a -m1 -o ' in sc_[A-Za-z0-9_]*' k.err | cut -c5-); ln=$(grep -a -m1 -o "$(basename $f):[0-9]*" k.err | cut -d: -f2)
    echo "CFILE $f fn=$n line=$ln"; s=$(grep -n "^static .*[ *]$n(.*{" $f | head -1 | cut -d: -f1)
    [ -n "$s" ] && sed -n "$s,$((s+30))p" $f | cut -c1-200 | sed 's/^/CSRC /'
    [ -n "$ln" ] && sed -n "$((ln-4)),$((ln+2))p" $f | cut -c1-200 | sed "s/^/CAT /"
  fi
  cd /tmp
done
