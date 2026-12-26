#!/bin/bash
# build.sh <driver> <cli-dist-main.js> <out-prefix>
# Real driver build, the same recipe as the box's canonical rigs (~/sc/rigs/<driver>/build.sh):
# compile the driver's zapo store entry with --provenance-sources on the C backend (a "-llvm" driver name: the LLVM backend).
# mysql2 is measured WITH --npm-static mysql2 (the defined mysql2 count).
# Writes <out-prefix>.txt (the compiler's full output, ending with rc=N) and, on rc=0, <out-prefix>.bin.
# Always exits 0: a refused build (rc=1) is the expected measurement, not a job failure.
set -u
driver=$1; cli=$(readlink -f "$2"); out=$(readlink -m "$3")
here=$(cd "$(dirname "$0")" && pwd)
. "$here/entries.sh"
mkdir -p "$(dirname "$out")"
cd "$here"
# the complete user-form programs need more than Node's default heap on a 16 GB runner; the compiler's own peak RSS and
# wall time go to the job log.
clock=()
[ -x /usr/bin/time ] && clock=(/usr/bin/time -f "compile: peak %M kB, wall %es, cpu %Us+%Ss" -o "$out.time")
SCRIPTC_DC_CENSUS=1 timeout 19800 "${clock[@]}" node --max-old-space-size=12288 --trace-gc -r "$here/mem-probe.cjs" "$cli" build "$entry" --provenance-sources "${extra[@]}" --backend "$backend" -o "$out.bin" > "$out.txt" 2>&1
rc=$?
echo "rc=$rc" >> "$out.txt"
# keep the binary of a successful build (uploaded as its own artifact); drop a partial one
[ "$rc" = 0 ] || rm -f "$out.bin"
echo "$driver: $(tail -1 "$out.txt") errors=$(grep -c ' - error SC' "$out.txt")"
[ -f "$out.time" ] && tail -1 "$out.time"
# the compiler's own memory: its resident peak (mem-probe.cjs; the C compiler's children are not in it) and, from the GC
# trace, the largest heap seen before a mark-compact and the largest that survived one.
grep '^compiler: ' "$out.txt"
awk '/Mark-Compact/ { for (i = 1; i <= NF; i++) if ($i == "Mark-Compact") { if ($(i+1) + 0 > b) b = $(i+1) + 0; for (k = i; k <= NF; k++) if ($k == "->") { if ($(k+1) + 0 > a) a = $(k+1) + 0 } } }
     END { printf "compiler heap: max %d MB before a mark-compact, max %d MB alive after one\n", b, a }' "$out.txt"
exit 0
