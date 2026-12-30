#!/bin/bash
# cnt-build.sh (LAB, agentreq): the C REST binary of main with the counters of cnt.py and a LAB_SITE at every site of rewrite.py; a planted program first
set -eu
. "$(dirname "${BASH_SOURCE[0]}")/env.sh"
H=$BENCH_DIR/harness; o=$BENCH_WORK/out/cnt; mkdir -p "$o" "$BENCH_WORK/art" "$BENCH_WORK/wrap"
REAL=$(command -v clang); log=$BENCH_WORK/wrap/sites.log; : > "$log"
cat > "$BENCH_WORK/wrap/clang" <<EOF
#!/bin/bash
for a in "\$@"; do case "\$a" in *.c) if [ -f "\$a" ] && grep -q 'sc_t[0-9]' "\$a"; then python3 -I "$H/rewrite.py" "\$a" >> "$log" || exit 1; fi;; esac; done
exec $REAL "\$@"
EOF
chmod +x "$BENCH_WORK/wrap/clang"; export PATH=$BENCH_WORK/wrap:$PATH
cp "$H/plant.ts" "$o/plant.ts"
( cd "$o" && "$BENCH_NODE" "$WT_DIR/packages/cli/dist/main.js" build plant.ts --backend c -o "$o/plant.bin" ) || exit 1
gcc -shared -fPIC -O2 -o "$o/shim.so" "$H/shim.c" -ldl
ADDR=$(nm "$o/plant.bin" | awk '$3=="lab_at_exit"{print $1}')
env LD_PRELOAD="$o/shim.so" LAB_ADDR="$ADDR" "$o/plant.bin" > "$o/plant.out" 2> "$o/plant.err"
echo "PLANT out=$(cat "$o/plant.out") $(grep '^LABPROBE CNT' "$o/plant.err" | head -1)"; cat "$log"
grep -qE '^LABPROBE CNT .*site_hooked=[1-9][0-9]{3,} site_live=[1-9][0-9]{3,}' "$o/plant.err" || { echo "PLANT NOT SEEN"; grep -n -B8 -A8 'JSON\|dyn_key_get' "$o"/*.c 2>/dev/null | head -60; exit 1; }
: > "$log"
SCC_CLI=$WT_DIR/packages/cli/dist/main.js timeout 2700 bash "$H/rest-build.sh" c "$o" || { grep -a 'error' "$o"/*.log | head -30; exit 1; }
awk '/sites in/{s+=$2} END{print "SITES " s; exit !(s>1000)}' "$log"
cp "$o/zapo-rest-mysql-c.bin" "$BENCH_WORK/art/cnt.bin"
