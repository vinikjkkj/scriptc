#!/bin/bash
# selfcb-build.sh main|cand (LAB): the redis bench program, C, with the pass counter in the runtime; cand rewrites the kept program text on its way to clang
set -eu
here=$(cd "$(dirname "$0")" && pwd); . "$here/env.sh"; side=$1
export SCC_CLI=$GITHUB_WORKSPACE/wt/packages/cli/dist/main.js EXTRA_ARGS=--keep-c SCRIPTC_PROF_CFLAGS=-DSCR_CYC_PASS_STAT
o=$BENCH_WORK/out/cand; mkdir -p "$o"; log=$GITHUB_WORKSPACE/patch.log; : > "$log"
[ -z "${LAB_HOLD:-}" ] || export SCRIPTC_PROF_CFLAGS="-DSCR_CYC_PASS_STAT -DSCR_LAB_HOLD -D_GNU_SOURCE -gline-tables-only -fno-omit-frame-pointer"
if [ "$side" = cand ] || [ -n "${LAB_HOLD:-}" ]; then
  real=$(command -v clang); mkdir -p "$GITHUB_WORKSPACE/wrap"
  cat > "$GITHUB_WORKSPACE/wrap/clang" <<W
#!/bin/bash
for i in "\$@"; do case "\$i" in *.c) if grep -q "_Command__convertValue" "\$i" 2>/dev/null && ! grep -q "lab_keep" "\$i"; then if [ $side = cand ]; then python3 -I "$here/selfcb-patch.py" "\$i" >> "$log" 2>&1 || exit 1; fi; if [ -n "${LAB_HOLD:-}" ] && ! grep -q "lab_register" "\$i"; then python3 -I "$here/holder-patch.py" "\$i" $side >> "$log" 2>&1 || exit 1; fi; fi ;; esac; done
if [ -n "\${LAB_CHECK:-}" ]; then for i in "\$@"; do case "\$i" in *.c) if grep -q "lab_keep" "\$i" 2>/dev/null; then "$real" "\$@" -fsyntax-only 2> "$log.cc"; echo \$? > "$log.rc"; exit 1; fi ;; esac; done; fi
exec "$real" "\$@"
W
  chmod +x "$GITHUB_WORKSPACE/wrap/clang"; export PATH=$GITHUB_WORKSPACE/wrap:$PATH
fi
bash "$here/mkbench.sh" redis messaging
"$BENCH_NODE" "$here/ladder-pace.mjs" "$TREE/packages/fake-server/bench-messaging-redis"
if [ -n "${LAB_CHECK:-}" ]; then
  bash "$here/build.sh" redis c "$o" plain > /dev/null 2>&1 || true
  cat "$log"; grep 'error' "$log.cc" | head -40 || true
  [ "$(cat "$log.rc" 2>/dev/null)" = 0 ] && echo "CHECK the patched file compiles" && exit 0
  echo "CHECK failed: rc=$(cat "$log.rc" 2>/dev/null || echo not reached)"; exit 1
fi
bash "$here/build.sh" redis c "$o" plain || { cat "$o"/*.log | grep -v warning: | tail -40; cat "$log"; exit 1; }
cat "$log"
if [ "$side" = cand ]; then grep -q '^patched' "$log" || { echo "the program text was never patched"; exit 1; }; fi
cp "$o/messaging-redis-c.bin" "$GITHUB_WORKSPACE/prog.bin"; sha256sum "$GITHUB_WORKSPACE/prog.bin"
