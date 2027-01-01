set -u
cd "$GITHUB_WORKSPACE/benchsrc"
. tests/bench/harness/env.sh
cli=$GITHUB_WORKSPACE/wt/packages/cli/dist/main.js
bash "$BENCH_DIR/harness/mkbench.sh" redis messaging
cp "$GITHUB_WORKSPACE/lab/lab/codecprobe/probe-codec.ts" "$TREE/packages/fake-server/bench-messaging-redis/probe-codec.ts"
cd "$TREE"
bad=0
for arm in base d e; do
  if [ $arm != base ]; then python3 -I "$BENCH_DIR/harness/codec/arm.py" $arm "$TREE" "$HOME"/.cache/scriptc/provenance/* || exit 1; fi
  node --import tsx packages/fake-server/bench-messaging-redis/probe-codec.ts > /tmp/$arm.node.out 2> /tmp/$arm.node.err; echo "PROBE $arm node rc=$? $(grep -a '^LAB' /tmp/$arm.node.err | tr '\n' ' ')"; cut -c1-200 /tmp/$arm.node.out
  grep -a -m3 'Error' /tmp/$arm.node.err
  for be in c llvm; do
    if ! (cd "$ZB_APP" && node --max-old-space-size=12288 "$cli" build tree/packages/fake-server/bench-messaging-redis/probe-codec.ts --backend $be --provenance-sources -o /tmp/$arm-$be.bin > /tmp/$arm-$be.log 2>&1); then echo "PROBE $arm $be BUILDFAIL"; grep -a -A4 'error SC' /tmp/$arm-$be.log | head -30; bad=1; continue; fi
    /tmp/$arm-$be.bin > /tmp/$arm.$be.out 2> /tmp/$arm.$be.err; echo "PROBE $arm $be rc=$? $(grep -a '^LAB' /tmp/$arm.$be.err | tr '\n' ' ')"
    if cmp -s /tmp/$arm.node.out /tmp/$arm.$be.out; then echo "PROBE $arm $be SAME"; else echo "PROBE $arm $be DIFF"; head -c 600 /tmp/$arm.$be.out; head -5 /tmp/$arm.$be.err; bad=1; fi
  done
done
# arm.py d ran last in the loop before e: put each arm in again and build the whole bench with it
python3 -I "$BENCH_DIR/harness/codec/arm.py" d "$TREE" "$HOME"/.cache/scriptc/provenance/* || exit 1
if SCC_CLI=$cli bash "$BENCH_DIR/harness/build.sh" redis llvm "$BENCH_WORK/out/d" plain; then echo "PROBE d bench BUILT"; else echo "PROBE d bench BUILDFAIL"; grep -a 'error SC' "$BENCH_WORK"/out/d/*.log | head -8 | cut -c1-600; bad=1; fi
python3 -I "$BENCH_DIR/harness/codec/arm.py" e "$TREE" "$HOME"/.cache/scriptc/provenance/* || exit 1
# the whole bench program with the arm in it: refusals that depend on the rest of the program show only here
if SCC_CLI=$cli bash "$BENCH_DIR/harness/build.sh" redis llvm "$BENCH_WORK/out/e" plain; then echo "PROBE e bench BUILT"; else echo "PROBE e bench BUILDFAIL"; grep -a 'error SC' "$BENCH_WORK"/out/e/*.log | head -8 | cut -c1-600; bad=1; fi
exit $bad
