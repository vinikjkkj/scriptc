#!/bin/bash
# count.sh <program> <binary> (LAB, viewlayout): one perf arm of the flood cell, then the same cell with uprobes counting every converter. env LAB_DIR, PERF (1|0)
set -u
program=$1; bin=$2; here=$(cd "$(dirname "$0")" && pwd); r=$BENCH_WORK/result
export LAB_SIZE=1 LAB_BACKLOG=2000 REP=1
. "$here/env.sh"; mkdir -p keep "$r"; chmod +x "$bin"; mkdir -p /tmp/vl; ln -sf "$bin" /tmp/vl/p
# mysql send: the bench's own send scenario (the flood cells only receive); CPU is user+sys of the whole run, setup included
send() { ( cd "$TREE" && env ZAPO_BENCH_STORE=mysql ZAPO_BENCH_SCENARIOS=send_1to1 ZAPO_BENCH_MESSAGES=4000 ZAPO_BENCH_CONTACTS=5 ZAPO_BENCH_PREKEY_TIMEOUT_MS=600000 ZAPO_BENCH_VERBOSE=1 "$@" ); }
if [ "$PERF" = 1 ]; then
  if [ "$program" = messaging-mysql ]; then
    send /usr/bin/time -f '%U %S' -o "$PWD/time.txt" perf record -F 999 -g -o "$PWD/p.data" -- "$bin" > perf-run.txt 2>&1; echo "perf arm rc=$?"
    perf script -i p.data | gzip > keep/send.script.gz
    awk 'END {printf "F {\"rx\":4000,\"cpuMsFrame\":%.4f}\n", ($1+$2)*1000/4000}' time.txt >> perf-run.txt
  else
    LAB_ARMS=ours-perf timeout 900 bash "$here/flood-job.sh" "$program" "$bin" > perf-run.txt 2>&1; echo "perf arm rc=$?"; cp $r/*.script.gz keep/ 2>/dev/null
  fi
  grep -a '^F \|INVALID\|messages/scenario\|send_1to1' perf-run.txt | cut -c1-600
fi
nm --defined-only "$bin" | awk '$2 ~ /^[tT]$/ {print $3}' > syms.txt
{ echo 'BEGIN { printf("READY\n"); }'
  for p in sc_dc_ sc_da_; do grep -q "^$p" syms.txt && echo "uprobe:/tmp/vl/p:$p* { @k[probe, arg0 ? *(uint32 *)(arg0 + 8) : 99] = count(); @cur[tid] = probe; }"; done
  grep -q '^sc_dfk' syms.txt && echo "uprobe:/tmp/vl/p:sc_dfk* { @d[probe] = count(); }"
  grep -q '^scr_dyn_is_ctor_instance$' syms.txt && echo "uretprobe:/tmp/vl/p:scr_dyn_is_ctor_instance /retval & 1/ { @c[@cur[tid]] = count(); }"
  echo 'END { clear(@cur); }'
} > p.bt
echo "symbols: converters $(grep -c '^sc_d[ca]_' syms.txt), dyn thunks $(grep -c '^sc_dfk' syms.txt), ctor test $(grep -c '^scr_dyn_is_ctor_instance$' syms.txt)"
sudo env BPFTRACE_MAX_PROBES=6000 BPFTRACE_STRLEN=128 BPFTRACE_MAX_STRLEN=128 BPFTRACE_MAP_KEYS_MAX=200000 BPFTRACE_MAX_MAP_KEYS=200000 bpftrace -B line p.bt > counts.txt 2> bt.err &
for i in $(seq 300); do grep -q READY counts.txt && break; sleep 1; done
grep -q READY counts.txt || { echo "bpftrace never ready"; tail -5 bt.err; exit 1; }
if [ "$program" = messaging-mysql ]; then send timeout 900 "$bin" > count-run.txt 2>&1; echo "count arm rc=$?"; echo 'F {"rx":4000}' >> count-run.txt
else LAB_ARMS=ours timeout 900 bash "$here/flood-job.sh" "$program" "$bin" > count-run.txt 2>&1; echo "count arm rc=$?"; fi
sudo pkill -INT -x bpftrace; wait
grep -a '^F \|INVALID\|messages/scenario\|send_1to1' count-run.txt | cut -c1-600; tail -3 bt.err
objdump -d --no-show-raw-insn "$bin" | awk '/^[0-9a-f]+ <.*>:$/ {f=$2; gsub(/[<>:]/,"",f)} /call.*<scr_dyn_is_ctor_instance>/ {print f}' | sort -u > lane.txt
python3 -I "$here/count.py" || true
