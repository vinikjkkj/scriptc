#!/bin/bash
# the two planted stretches must read near 100 and near 0 (env WT_DIR = the counting compiler)
set -eu
cd "$WT_DIR"
node packages/cli/dist/main.js build tests/bench/harness/stretch-ctl.ts --backend c -o "$RUNNER_TEMP/ctl.bin"
SCR_LAB_STRETCH=1 "$RUNNER_TEMP/ctl.bin" > "$RUNNER_TEMP/ctl.txt" 2>&1
cat "$RUNNER_TEMP/ctl.txt"
awk '/^\[stretch\]/ { for (i=1;i<=NF;i++) { split($i,kv,"="); v[kv[1]]=kv[2] } n++; s[n]=v["maxShare"]+0 } END { printf "CONTROL stretches=%d busy=%.1f empty=%.1f\n", n, s[1], s[n]; exit !(n>=2 && s[1]>80 && s[n]<10) }' "$RUNNER_TEMP/ctl.txt"
