# step a: does the walk settle on the library part alone? lib.sh <wt>
set -u
cli=$PWD/$1/packages/cli/dist/main.js; lab=$(cd "$(dirname "$0")" && pwd)
rm -rf /tmp/z /tmp/zt; curl -fsSL https://codeload.github.com/vinikjkkj/zapo/tar.gz/cdd1464f09f5ccd9944e501be2902a059efc8c76 | tar -xz -C /tmp --strip-components=1 --one-top-level=zt
node "$lab/lib.cjs" /tmp/zt/spec/proto/index.js /tmp/z | cut -c1-600
cd /tmp/z
SCRIPTC_CALLTREE_TRACE=1 SCRIPTC_CALLTREE=report timeout 600 node --max-old-space-size=12288 "$cli" build main.ts --provenance-sources --backend c -o a.bin > b.log 2>&1; echo "build rc=$?"
grep -a '^walk count\|^walk node' b.log | cut -c1-400
grep -a '^CALLTREE' b.log | cut -c1-900
grep -a -m4 "error\|Error" b.log | cut -c1-300
grep -a -q "^CALLTREE files" b.log || { echo "NO REPORT"; exit 1; }
