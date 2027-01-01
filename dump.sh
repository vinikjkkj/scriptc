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
grep -a -m12 '^ *#[0-9]\|ERROR' san.err | cut -c1-200 | sed 's/^/STACK /'
gdb -batch -ex run -ex bt -ex 'frame 1' -ex 'info line *$pc' ./plain.bin 2>&1 | grep -a '^#\|signal\|Line ' | cut -c1-200 | sed 's/^/GDB /'
f=$(find /tmp/x -name 'p0.c' | head -1); echo "CFILE $f $(wc -l < $f)"
grep -a -n '' $f | sed 's/^/C /' | cut -c1-260
