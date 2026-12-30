#!/bin/bash
# selfcb-run.sh send|recv|flood (LAB): main | cand | main2 | Node on one machine, order reversed on even reps; every arm is a fresh copy of its binary
set -u
here=$(cd "$(dirname "$0")" && pwd); . "$here/env.sh"; cell=$1; d=$BENCH_WORK/arms; r=$BENCH_WORK/result; mkdir -p "$d" "$r"; log=$GITHUB_WORKSPACE/cyc.log; : > "$log"
arm() { # <name> <binary>: a wrapper that keeps the pid and folds the pass lines into one line
  cp "$2" "$d/$1.bin"; chmod +x "$d/$1.bin"
  cat > "$d/$1" <<W
#!/bin/bash
tag=$1; [ -n "\${SCR_HEAP_TRIM_STAT:-}" ] && tag=$1-ctl
exec "$d/$1.bin" 2> >(awk -v t=\$tag -v L="$log" '/^\\[cycpass\\]/ { n++; split(\$2,a,"="); v+=a[2]; split(\$3,b,"="); f+=b[2]; next } /^LAB / { lab=\$0; next } { print; fflush() } END { printf "CYC %s passes=%d visits=%.0f freed=%.0f %s\\n", t, n, v, f, lab >> L }' >&2)
W
  chmod +x "$d/$1"
}
arm main "$GITHUB_WORKSPACE/main.bin"; arm cand "$GITHUB_WORKSPACE/cand.bin"; arm main2 "$GITHUB_WORKSPACE/main.bin"
if [ "$cell" = rule ] || [ "$cell" = rulesend ]; then
  # main | the candidate with the rule never applied | the candidate | main again; every one of the 24 orders once over 24 repetitions
  arms4=(base test all base2); perms=()
  for a in 0 1 2 3; do for b in 0 1 2 3; do for c in 0 1 2 3; do for e in 0 1 2 3; do
    [ $a != $b ] && [ $a != $c ] && [ $a != $e ] && [ $b != $c ] && [ $b != $e ] && [ $c != $e ] && perms+=("${arms4[$a]},${arms4[$b]},${arms4[$c]},${arms4[$e]}")
  done; done; done; done
  dir=recv; [ "$cell" = rulesend ] && dir=send
  bash "$here/mkbench.sh" redis messaging; "$BENCH_NODE" "$here/ladder-pace.mjs" "$TREE/packages/fake-server/bench-messaging-redis"
  export LAB_DIR=$dir LAB_GAP=1000 LAB_KIND=final LAB_WIN=360 LAB_NOCTL=1 LAB_ORDER=fixed BASE_BIN=$d/main.bin SCR_SELFCB_STAT=1 LAB_ARMS=${perms[$(( (REP - 1) % 24 ))]}
  timeout 2700 "$BENCH_NODE" "$here/pace.mjs" messaging-redis "$d/cand.bin" "$r" > run.txt 2>&1; echo "pace rc=$? order=$LAB_ARMS"
  grep -a '^RUN\|^SELF\|^ENC\|^DB\|INVALID\|^SEEN' run.txt | cut -c1-400
  grep -q '^SELF all: groups=[1-9]' run.txt || { echo "REACH FAILED: the rule freed nothing in the candidate arm"; exit 1; }
  exit 0
elif [ "$cell" = holder ]; then
  bash "$here/mkbench.sh" redis messaging; "$BENCH_NODE" "$here/ladder-pace.mjs" "$TREE/packages/fake-server/bench-messaging-redis"
  export LAB_DIR=recv LAB_GAP=1000 LAB_KIND=final LAB_WIN=120 LAB_NOCTL=1 LAB_ORDER=fixed BASE_BIN=$d/main.bin LAB_ARMS=base,all
  timeout 1500 "$BENCH_NODE" "$here/pace.mjs" messaging-redis "$d/cand.bin" "$r" > run.txt 2>&1; echo "pace rc=$?"
  grep -a '^RUN\|^ENC\|INVALID\|^PID\|^WINAT' run.txt | cut -c1-300
  ls -la "$d" | cut -c20-
  python3 -I "$here/holder-sum.py" "$d" run.txt
  exit 0
elif [ "$cell" = confirm ]; then
  # receive, paced, the three binary arms only; all six orders by repetition; the plain binaries, so their pass lines reach pace.mjs
  orders=(base,all,base2 base,base2,all all,base,base2 all,base2,base base2,base,all base2,all,base)
  bash "$here/mkbench.sh" redis messaging; "$BENCH_NODE" "$here/ladder-pace.mjs" "$TREE/packages/fake-server/bench-messaging-redis"
  export LAB_DIR=recv LAB_GAP=1000 LAB_KIND=final LAB_WIN=360 LAB_NOCTL=1 LAB_ORDER=fixed BASE_BIN=$d/main.bin LAB_ARMS=${orders[$(( (REP - 1) % 6 ))]}
  timeout 1900 "$BENCH_NODE" "$here/pace.mjs" messaging-redis "$d/cand.bin" "$r" > run.txt 2>&1; echo "pace rc=$? order=$LAB_ARMS"
  grep -a '^RUN\|^PASS\|^ENC\|^DB\|INVALID\|^SEEN' run.txt | cut -c1-400
  exit 0
elif [ "$cell" = flood ]; then
  order="main cand main2 node"; [ $((REP % 2)) = 0 ] && order="node main2 cand main"
  export LAB_SIZE=1 LAB_BACKLOG=2000; mkdir -p "$BENCH_WORK/out"
  # the tree is patched ONCE: a second pass over the fake server's files leaves every later arm without a session
  S=$TREE/packages/fake-server/bench-messaging-redis
  bash "$here/mkbench.sh" redis messaging && "$BENCH_NODE" "$here/ladder-pace.mjs" "$S" && "$BENCH_NODE" "$here/flood-server.mjs" "$S" || exit 1
  for a in $order; do
    if [ "$a" = node ]; then LAB_ARMS=node PLAIN_BIN=$d/main timeout 600 "$BENCH_NODE" "$here/flood-msg.mjs" messaging-redis > run.txt 2>&1
    else LAB_ARMS=ours PLAIN_BIN=$d/$a timeout 600 "$BENCH_NODE" "$here/flood-msg.mjs" messaging-redis > run.txt 2>&1; fi
    echo "ARM $a rc=$?"; grep -a '^F \|INVALID' run.txt | sed "s/^F /F $a /" | cut -c1-700
  done
else
  bash "$here/mkbench.sh" redis messaging; "$BENCH_NODE" "$here/ladder-pace.mjs" "$TREE/packages/fake-server/bench-messaging-redis"
  # pace.mjs runs BASE_BIN for the arms base and base2 and its own binary for all
  export LAB_DIR=$cell LAB_GAP=1000 LAB_KIND=final BASE_BIN=$d/main LAB_ARMS=base,all,base2,node
  timeout 1500 "$BENCH_NODE" "$here/pace.mjs" messaging-redis "$d/cand" "$r" > run.txt 2>&1; echo "pace rc=$?"
  grep -a '^RUN\|^ENC\|^DB\|INVALID\|^SEEN' run.txt | cut -c1-400
fi
sleep 2; cat "$log"
