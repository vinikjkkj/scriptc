#!/bin/bash
# count.sh <program> <binary> (LAB, viewlayout): one perf arm of the flood cell, then the same cell with uprobes counting every converter. env LAB_DIR, PERF (1|0)
set -u
program=$1; bin=$2; here=$(cd "$(dirname "$0")" && pwd); r=$BENCH_WORK/result
export LAB_SIZE=1 LAB_BACKLOG=2000 REP=1
if [ "$PERF" = 1 ]; then LAB_ARMS=ours-perf timeout 900 bash "$here/flood-job.sh" "$program" "$bin" > perf-run.txt 2>&1; echo "perf arm rc=$?"; grep -a '^F \|INVALID' perf-run.txt | cut -c1-600; mkdir -p keep; cp $r/*.script.gz keep/ 2>/dev/null; fi
nm --defined-only "$bin" | awk '$2 ~ /^[tT]$/ {print $3}' > syms.txt
{ echo 'BEGIN { printf("READY\n"); }'
  for p in sc_dc_ sc_da_; do grep -q "^$p" syms.txt && echo "uprobe:$bin:$p* { @k[func, arg0 ? *(uint32 *)(arg0 + 8) : 99] = count(); }"; done
  grep -i 'typecast' syms.txt | while read -r s; do echo "uprobe:$bin:\"$s\" { @t[func] = count(); }"; done
  grep -q '^scr_dyn_is_ctor_instance$' syms.txt && echo "uretprobe:$bin:scr_dyn_is_ctor_instance /retval & 1/ { @c[usym(reg(\"ip\"))] = count(); }"
} > p.bt
echo "symbols: converters $(grep -c '^sc_d[ca]_' syms.txt), typecast $(grep -ci typecast syms.txt), ctor test $(grep -c '^scr_dyn_is_ctor_instance$' syms.txt)"
sudo env BPFTRACE_MAX_PROBES=6000 BPFTRACE_MAP_KEYS_MAX=200000 BPFTRACE_MAX_MAP_KEYS=200000 bpftrace -B line p.bt > counts.txt 2> bt.err &
for i in $(seq 300); do grep -q READY counts.txt && break; sleep 1; done
grep -q READY counts.txt || { echo "bpftrace never ready"; tail -5 bt.err; exit 1; }
LAB_ARMS=ours timeout 900 bash "$here/flood-job.sh" "$program" "$bin" > count-run.txt 2>&1; echo "count arm rc=$?"
sudo pkill -INT -x bpftrace; wait
grep -a '^F \|INVALID' count-run.txt | cut -c1-600
objdump -d --no-show-raw-insn "$bin" | awk '/^[0-9a-f]+ <.*>:$/ {f=$2; gsub(/[<>:]/,"",f)} /call.*<scr_dyn_is_ctor_instance>/ {print f}' | sort -u > lane.txt
python3 -I "$here/count.py" || true
