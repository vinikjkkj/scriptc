# variants.sh <wt>: hand-written shapes of the reduced crash, each Node / C / LLVM / C sanitized
set -u
cli=$PWD/$1/packages/cli/dist/main.js
rm -rf /tmp/v; mkdir -p /tmp/v
TSC='{ "compilerOptions": { "target": "ES2020", "module": "CommonJS", "moduleResolution": "Node", "strict": true, "lib": ["ES2020", "dom"] } }'
mk() { mkdir -p /tmp/v/$1; printf '%s\n' "$TSC" > /tmp/v/$1/tsconfig.json; printf '%s\n' '{ "name": "v", "private": true }' > /tmp/v/$1/package.json; cat > /tmp/v/$1/$2; }
dts() { printf 'export declare const x: any\n' > /tmp/v/$1/m.d.ts; printf "import { x } from './m'\nconsole.log('up', x)\n" > /tmp/v/$1/main.ts; }
H='var o = Object.getOwnPropertyNames, r = (e, t) => function () { return t || (0, e[o(e)[0]])((t = { exports: {} }).exports, t), t.exports; }'
mk helper-called m.js <<X; dts helper-called
$H, k = r({ "a.js"(e, t) { t.exports = 1; } });
module.exports.x = k();
X
mk helper-uncalled m.js <<X; dts helper-uncalled
$H, k = r({ "a.js"(e, t) { t.exports = 1; } });
module.exports.x = 1;
X
mk helper-alone m.js <<X; dts helper-alone
$H;
module.exports.x = 1;
X
mk plain-names m.js <<X; dts plain-names
var r = function (e, t) { return function () { return t || (t = 2), t; }; }, k = r({});
module.exports.x = k();
X
mk default-param m.js <<X; dts default-param
var r = (e, t) => function () { return t || (t = 2), t; };
module.exports.x = r(0)();
X
mk inline-ts main.ts <<'X'
const o: any = Object.getOwnPropertyNames
const r = (e: any, t?: any) => function (): any { return t || (0, e[o(e)[0]])((t = { exports: {} }).exports, t), t.exports }
const k = r({ 'a.js'(_e: any, t: any) { t.exports = 1 } })
console.log('up', k())
X
mk inline-ts-min main.ts <<'X'
const r = (t?: any) => function (): any { return t || (t = 2), t }
console.log('up', r()())
X
for d in /tmp/v/*/; do
  v=$(basename $d); cd $d
  n=$( [ -f m.js ] && node -e "require('./m.js'); console.log('ok')" 2>&1 | tail -1 || echo ts )
  for mode in prov noprov; do
    flags=; [ $mode = prov ] && flags=--provenance-sources
    for be in c llvm san; do
      extra="--backend $be"; [ $be = san ] && extra="--backend c --sanitize"
      if node $cli build main.ts $extra $flags -o $be.bin > $be.log 2>&1; then
        timeout 30 ./$be.bin > $be.out 2> $be.err; rc=$?
        echo "VAR $v $mode $be node=$n rc=$rc out=$(head -c 60 $be.out | tr '\n' ' ') $(grep -a -m1 -o 'Sanitizer:.*\|cxa_atexit.*' $be.err) $(grep -a -m1 -o '#0 .*' $be.err | cut -c1-90)"
      else echo "VAR $v $mode $be BUILDFAIL $(grep -a -m1 -o 'error SC.*' $be.log | cut -c1-140)"; fi
    done
  done
  cd /tmp
done
