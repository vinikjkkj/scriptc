# dump.sh <wt>: the exact 404-byte module, its whole emitted C and the faulting stack
set -u
cli=$PWD/$1/packages/cli/dist/main.js
rm -rf /tmp/x; mkdir -p /tmp/x/spec/proto
cp lab/lab/codecprobe/proto.ts /tmp/x/
cp lab/lab/codecprobe/spec/proto/index.d.ts lab/lab/codecprobe/spec/proto/package.json /tmp/x/spec/proto/
cp lab/reduced.js /tmp/x/spec/proto/index.js
printf '%s\n' "import { proto } from './proto'" "console.log('up', typeof proto)" > /tmp/x/p0.ts
printf '%s\n' '{ "compilerOptions": { "target": "ES2020", "module": "CommonJS", "moduleResolution": "Node", "strict": true, "lib": ["ES2020", "dom"] } }' > /tmp/x/tsconfig.json
cd /tmp/x
node -e "require('./spec/proto/index.js'); console.log('NODE ok')"
export SCRIPTC_PROF_CFLAGS=-g
for m in plain san; do
  s=; [ $m = san ] && s=--sanitize
  node $cli build p0.ts --backend c --provenance-sources $s --keep-c -o $m.bin > $m.log 2>&1; echo "BUILD $m rc=$?"
  ./$m.bin > $m.out 2> $m.err; echo "RUN $m rc=$?"
done
node $cli build p0.ts --backend llvm --provenance-sources -o llvm.bin > llvm.log 2>&1; echo "BUILD llvm rc=$?"
for b in plain llvm; do
  gdb -batch -ex 'break main' -ex run -ex 'x/24i $pc' -ex 'break sc_dfa_rzmjos' -ex 'break atexit' -ex 'break __cxa_atexit' -ex continue -ex bt -ex 'info registers rip rsp rdi rsi rdx' -ex 'x/4ga $sp' -ex continue -ex bt -ex 'x/4ga $sp' -ex continue -ex bt -ex 'x/4ga $sp' ./$b.bin 2>&1 | grep -av '^$' | cut -c1-200 | sed "s/^/G-$b /"
  nm -n $b.bin | grep -a -B3 -A3 'sc_dfa_rzmjos\| main$' | sed "s/^/NM-$b /"
  readelf -h $b.bin | grep -a 'Entry\|Type' | sed "s/^/ELF-$b /"
  readelf -x .init_array $b.bin | head -8 | sed "s/^/INIT-$b /"
done
