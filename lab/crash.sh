#!/bin/bash
# build and run one row on both backends, plain and sanitized; print what it says and where it dies
cli=$GITHUB_WORKSPACE/wt/packages/cli/dist/main.js
row=$GITHUB_WORKSPACE/wt/tests/corpus/$(cd $GITHUB_WORKSPACE/wt/tests/corpus && ls 25380-*.ts)
cd "$GITHUB_WORKSPACE/wt/tests/corpus"
export ASAN_OPTIONS=detect_leaks=1 UBSAN_OPTIONS=print_stacktrace=1
for be in c llvm; do for san in plain san; do
  o=$RUNNER_TEMP/$be-$san; mkdir -p $o
  extra=; [ $san = san ] && extra=--sanitize
  echo "===== $be $san build"
  SCRIPTC_VIEW_WHY=1 node $cli build "$row" -o $o/p --backend $be $extra 2>&1 | tail -30
  [ -x $o/p ] || continue
  echo "===== $be $san run"; timeout 60 $o/p >$o/out 2>$o/err; echo "rc=$?"; head -c 300 $o/out; echo; head -60 $o/err
  echo "===== $be $san gdb"; timeout 200 gdb -batch -ex 'set pagination off' -ex run -ex 'bt 30' -ex 'info registers rip' -ex 'x/4i $pc' $o/p 2>&1 | grep -v "^\[" | tail -45
done; done
echo "===== emitted C"; ls $RUNNER_TEMP/c-plain; f=$(ls $RUNNER_TEMP/c-plain/*.c | head -1); python3 -I $GITHUB_WORKSPACE/lab/dump.py "$f"
