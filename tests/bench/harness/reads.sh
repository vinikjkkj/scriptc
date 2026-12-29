#!/bin/bash
# reads.sh <program> <plain|ordered> <send|recv> (LAB, ram10): one short paced chat of an earlier run's binary under lackey; which constant bytes are loaded.
set -u
. "$(dirname "${BASH_SOURCE[0]}")/env.sh"
program=$1; which=$2; dir=$3
H=$BENCH_DIR/harness; o=$BENCH_WORK/out/cand; D=$BENCH_WORK/reads; mkdir -p "$D" "$BENCH_WORK/result"
store=${program#messaging-}
if [ "$program" = rest ]; then n=zapo-rest-mysql-c; SCC_CLI=unused INSTALL_ONLY=1 bash "$H/rest-build.sh" c "$o" || exit 1
else n=$program-c; bash "$H/mkbench.sh" "$store" messaging || exit 1; $BENCH_NODE "$H/ladder-pace.mjs" "$TREE/packages/fake-server/bench-messaging-$store" || exit 1; fi
[ $which = ordered ] && n=$n-ordered
bin=$o/$n.bin; chmod +x "$bin"
gcc -O2 -o "$D/readtrace" "$H/readtrace.c" || exit 1
gcc -O1 -o "$D/planted" "$H/planted.c" || exit 1
image() { readelf -lW "$1" | awk '$1=="LOAD"{print $3, $6}' | { max=0; while read v m; do e=$((v + m)); [ $e -gt $max ] && max=$e; done; echo $max; }; }
bias() { readelf -h "$1" | grep -q 'Type: *DYN' && echo 108000 || echo 0; }
wrap() { # <binary> <name> : a script that runs the binary under lackey with the filter on the log fd
  cat > "$D/$2.sh" <<W
#!/bin/bash
echo \$\$ > $D/$2.pid
exec valgrind --tool=lackey --trace-mem=yes --basic-counts=no --log-fd=9 $1 "\$@" 9> >($D/readtrace $(bias $1) $(image $1) $D/$2.flag $D/$2.pid $(basename $1) $D/$2.bits > $D/$2.trace 2>&1; touch $D/$2.done)
W
  chmod +x "$D/$2.sh"
}
waitdone() { for i in $(seq 1 600); do [ -e "$D/$1.done" ] && return 0; sleep 1; done; echo "NO TRACE $1"; return 1; }
wrap "$D/planted" planted; "$D/planted.sh"; waitdone planted || exit 1; cat "$D/planted.trace"
python3 -I "$H/replay.py" planted "$D/planted" "$D/planted.bits"
wrap "$bin" app; export LAB_PHASE=$D/app.flag
s=$(date +%s)
if [ "$program" = rest ]; then
  ( cd "$TREE" && LAB_KIND=train LAB_ONLY=$dir LAB_SLOW=40 REST_APPDIR=$BENCH_WORK/rest ZAPO_FAKE_SERVER=$TREE/packages/fake-server SCR_PGO_BIN=$D/app.sh timeout 9000 $BENCH_NODE --import tsx "$H/rest-pace.mts" "$bin" "$BENCH_WORK/result" ) 2>&1 | tail -40; rc=${PIPESTATUS[0]}
else
  ( cd "$TREE" && LAB_DIR=$dir LAB_CHAT=est LAB_COUNT=30 LAB_GAP=1000 LAB_WARM=10 LAB_SETTLE_S=1 LAB_IDLE_S=0 LAB_AFTER_S=0 ZAPO_BENCH_SCENARIOS=send_1to1,recv_1to1 ZAPO_BENCH_CONTACTS=5 ZAPO_BENCH_STORE=$store ZAPO_BENCH_JSON=1 timeout 9000 "$D/app.sh" 2>&1 ) | while IFS= read -r l; do case $l in "@@WIN pace begin") touch "$LAB_PHASE";; "@@WIN pace end") touch "$LAB_PHASE.end";; esac; case $l in *rror*|*imeout*|"@@WIN"*) echo "${l:0:200}";; esac; done; rc=${PIPESTATUS[0]}
fi
echo "APP rc=$rc secs=$(( $(date +%s) - s ))"
# a driver that failed leaves our app running and its trace open: stop that one process so the trace says how far it came
if [ $rc != 0 ] && [ ! -e "$D/app.done" ] && kill -0 "$(cat "$D/app.pid")" 2> /dev/null; then echo "stopping our app $(cat "$D/app.pid")"; kill "$(cat "$D/app.pid")"; fi
waitdone app || exit 1
cat "$D/app.trace"
grep -q MAPBASE "$D/app.trace" || { echo NO-MAPBASE; exit 1; }
awk '/^MAPBASE/ && $2 != $4 {bad=1} END {exit bad}' "$D/app.trace" || { echo BAD-BIAS; exit 1; }
sha256sum "$bin"
python3 -I "$H/replay.py" "$bin" "$D/app.bits" "$program $which $dir"
exit $rc
