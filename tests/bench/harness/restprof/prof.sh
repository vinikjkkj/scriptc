#!/bin/bash
# prof.sh <label> <dir with the entry> <entry> <outdir> <extra cli args...>: LAB ONLY. One CPU-profile run and one call-count run of the frontend.
label=$1; dir=$2; entry=$3; o=$4; shift 4
H=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$o/$label"; cd "$dir"
args=("$SCC_CLI" build "$entry" --provenance-sources "$@" --backend c -o "$o/$label/x.bin")
s=$(date +%s)
RP_BUSY_MS=5000 node --max-old-space-size=12288 --cpu-prof --cpu-prof-interval=5000 --cpu-prof-dir="$o/$label/prof" --import "$H/preload.mjs" "${args[@]}" > "$o/$label/prof.log" 2>&1
echo "RP $label profile run rc=$? secs=$(( $(date +%s) - s ))"; grep "^RPPHASE" "$o/$label/prof.log"
s=$(date +%s)
NODE_V8_COVERAGE="$o/$label/cov" node --max-old-space-size=12288 --import "$H/preload.mjs" "${args[@]}" > "$o/$label/cov.log" 2>&1
echo "RP $label coverage run rc=$? secs=$(( $(date +%s) - s ))"; grep "^RPPHASE" "$o/$label/cov.log"
tail -3 "$o/$label/prof.log"
python3 "$H/report.py" "$o/$label/prof" "$o/$label/cov" "$label"
