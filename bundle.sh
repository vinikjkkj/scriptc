# bundle.sh <wt>: the report alone, on zapo's real codec bundle (the report is written before lowering, so the build is cut after it)
set -u
cli=$PWD/$1/packages/cli/dist/main.js
rm -rf /tmp/z; mkdir -p /tmp/z/spec
curl -fsSL https://codeload.github.com/vinikjkkj/zapo/tar.gz/cdd1464f09f5ccd9944e501be2902a059efc8c76 | tar -xz -C /tmp --strip-components=1 --one-top-level=zt
cp -r /tmp/zt/spec/proto /tmp/z/spec/proto
cd /tmp/z
printf '%s\n' '{ "compilerOptions": { "target": "ES2020", "module": "CommonJS", "moduleResolution": "Node", "strict": true, "lib": ["ES2020", "dom"] } }' > tsconfig.json
cat > main.ts <<'TS'
import { waproto as proto } from './spec/proto'
console.log(proto.RecordStructure.encode({}).finish().length, proto.RecordStructure.decode(new Uint8Array(0)))
console.log(proto.SenderKeyRecordStructure.encode({}).finish().length, proto.SenderKeyRecordStructure.decode(new Uint8Array(0)))
TS
SCRIPTC_CALLTREE_TRACE=1 SCRIPTC_CALLTREE=report timeout 600 node --max-old-space-size=12288 "$cli" build main.ts --provenance-sources --backend c -o a.bin > b.log 2>&1; echo "build rc=$?"
timeout 900 node --max-old-space-size=12288 "$cli" build main.ts --provenance-sources --backend c -o off.bin > off.log 2>&1; echo "report off: build rc=$? $(grep -a -m1 -o 'error SC.*' off.log | cut -c1-120)"
grep -a '^walk ' b.log | tail -24 | cut -c1-700
grep -a -m40 '^CALLTREE' b.log | cut -c1-1200
for w in idiom-return handover; do SCRIPTC_CALLTREE=report SCRIPTC_CALLTREE_WITHOUT=$w timeout 900 node --max-old-space-size=12288 "$cli" build main.ts --provenance-sources --backend c -o w.bin 2>&1 | grep -a '^CALLTREE' | sed "s/^/WITHOUT $w /" | cut -c1-600; done
grep -a -m6 "error\|Error" b.log | cut -c1-300
grep -a -q "^CALLTREE files" b.log || { echo "NO REPORT"; exit 1; }
