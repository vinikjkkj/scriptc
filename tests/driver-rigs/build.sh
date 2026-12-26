#!/bin/bash
# build.sh <driver> <cli-dist-main.js> <out-prefix>
# Real driver build, the same recipe as the box's canonical rigs (~/sc/rigs/<driver>/build.sh):
# compile the driver's zapo store entry with --provenance-sources on the C backend.
# mysql2 is measured WITH --npm-static mysql2 (the defined mysql2 count).
# Writes <out-prefix>.txt (the compiler's full output, ending with rc=N) and, on rc=0, <out-prefix>.bin.
# Exits 0 for the measured drivers (mysql2 pg ioredis mongodb): a refused build (rc=1) is the expected measurement, not a job failure.
# The zapo entries (zapo-core, zapo-startup) are STRICT, see the end of this file: they exit with the compiler's rc and fail on a zero WaClient control.
set -u
driver=$1; cli=$(readlink -f "$2"); out=$(readlink -m "$3")
here=$(cd "$(dirname "$0")" && pwd)
. "$here/entries.sh"
mkdir -p "$(dirname "$out")"
cd "$here"
# A/B of the emitted text and the compiler's own cost, on one runner: the base compiler is built here, both emit the same entry.
export SCRIPTC_NO_BUILD_CACHE=1
wt=$(cd "$(dirname "$cli")/../../.." && pwd)
base_wt=$(dirname "$wt")/wt-base
git -C "$wt" fetch -q --depth 1 origin "$AB_BASE" && git -C "$wt" worktree add -q --detach "$base_wt" FETCH_HEAD
( cd "$base_wt" && pnpm install --frozen-lockfile && pnpm build ) > "$out.basebuild.txt" 2>&1 || { tail -30 "$out.basebuild.txt"; exit 4; }
# hashes of the emitted units, with the two checkouts' and the two output folders' paths made the same
hashes() { (cd "$1" && for f in $(ls *.c *.h *.ll 2>/dev/null | sort); do echo "$(sed "s#$base_wt/#$wt/#g; s#$1/#OUT/#g" "$f" | sha256sum | cut -c1-64) $f $(wc -c < "$f")"; done); }
mkdir -p "$out.base.d" "$out.cand.d"
# AB_REPS: the compiler stopped right after emission, the two arms taking turns, so that the peak is judged on several runs of each.
if [ -n "${AB_REPS:-}" ]; then
  export AB_EMIT_ONLY=1
  # the C compiler refuses to compile, so a run ends once every emitted file is on disk; its version questions are still answered
  fake=$(mktemp -d)
  printf '#!/bin/bash\ncase " $* " in *" -c "*|*" -o "*) echo "ABSTOP: emission done" >&2; exit 1 ;; esac\nexec %s "$@"\n' "$(command -v clang)" > "$fake/clang"
  chmod +x "$fake/clang"
  export PATH="$fake:$PATH"
  for rep in $(seq "$AB_REPS"); do
    for arm in base cand; do
      run=$cli; [ "$arm" = base ] && run=$base_wt/packages/cli/dist/main.js
      rm -rf "$out.rep.d"; mkdir -p "$out.rep.d"
      node --max-old-space-size="${DRIVER_NODE_HEAP_MB:-12288}" --trace-gc --expose-gc -r "$here/ab-tap.cjs" "$run" build "$entry" --provenance-sources "${extra[@]}" --backend "$backend" -o "$out.rep.d/x.bin" > "$out.rep.txt" 2>&1
      rc=$?
      heap=$(awk '/Mark-Compact/ { for (i = 1; i <= NF; i++) if ($i == "Mark-Compact") { if ($(i+1) + 0 > b) b = $(i+1) + 0; for (k = i; k <= NF; k++) if ($k == "->") { if ($(k+1) + 0 > a) a = $(k+1) + 0 } } } END { printf "before_mc=%d alive_after_mc=%d", b, a }' "$out.rep.txt")
      echo "REP $rep $arm rc=$rc $(grep '^ABEXIT' "$out.rep.txt") $heap stopped_at_cc=$(grep -c ABSTOP "$out.rep.txt") emitted=$(cat "$out.rep.d"/*.c "$out.rep.d"/*.ll 2>/dev/null | wc -c)"
      grep '^ABTAP' "$out.rep.txt" | sed "s/^/REPTAP $rep $arm /"
    done
  done
  echo "rc=0" > "$out.txt"
  : > "$out.bin"
  exit 0
fi
node --max-old-space-size="${DRIVER_NODE_HEAP_MB:-12288}" --expose-gc -r "$here/mem-probe.cjs" -r "$here/ab-tap.cjs" "$base_wt/packages/cli/dist/main.js" build "$entry" --provenance-sources "${extra[@]}" --backend "$backend" -o "$out.base.d/x.bin" > "$out.base.txt" 2>&1
echo "AB base rc=$?"; grep -E '^(ABTAP|compiler: )' "$out.base.txt"; hashes "$out.base.d" > "$out.base.sha"
cp "$out.base.sha" /dev/stdout
timeout 19800 node --max-old-space-size="${DRIVER_NODE_HEAP_MB:-12288}" --trace-gc --expose-gc -r "$here/mem-probe.cjs" -r "$here/ab-tap.cjs" "$cli" build "$entry" --provenance-sources "${extra[@]}" --backend "$backend" -o "$out.cand.d/x.bin" > "$out.txt" 2>&1
rc=$?
echo "AB cand rc=$rc"; grep -E '^(ABTAP|compiler: )' "$out.txt"; hashes "$out.cand.d" | tee "$out.cand.sha"
if [ -s "$out.base.sha" ] && cmp -s "$out.base.sha" "$out.cand.sha"; then echo "AB SAME emitted text"; else echo "AB DIFF emitted text"; diff "$out.base.sha" "$out.cand.sha"; fi
[ "$rc" = 0 ] && cp "$out.cand.d/x.bin" "$out.bin"
# the goal: the candidate under Node's DEFAULT heap
node -r "$here/mem-probe.cjs" "$wt/packages/cli/dist/main.js" build "$entry" --provenance-sources "${extra[@]}" --backend "$backend" -o "$out.cand.d/default.bin" > "$out.default.txt" 2>&1
echo "AB default-heap cand rc=$?"; grep -E '^compiler: |heap limit|out of memory|error SC' "$out.default.txt" | head -8
node -p '"AB node default heap limit MB " + Math.round(require("v8").getHeapStatistics().heap_size_limit / 1048576)'
# zapo-core entries: which zapo-js core sources the build reached. A lowered class keeps its name in the binary (error texts and
# inspect names), so `lowered` counts the class-name strings of a successful build; `errors` counts the error lines a refused build
# names the file in. The controls: WaClient (always reached) must read above zero in lowered, and NoSuchFileZ (no package has it)
# must read zero in both.
if [ "${entry}" = zapo-core.ts ]; then
  for f in WaMessageDispatchCoordinator SenderKeyManager WaNoiseSession WaMediaTransferClient SignalIdentitySyncApi WaClient NoSuchFileZ; do
    lowered=0; [ "$rc" = 0 ] && lowered=$(strings -a "$out.bin" | grep -c "$f")
    errs=$(grep ' - error SC' "$out.txt" | grep -c "/$f.ts:")
    echo "reach $f: lowered=$lowered errors=$errs" | tee -a "$out.txt"
  done
fi
# The zapo entries are STRICT: they are the gate for real zapo, so a build that did not complete (an out-of-memory abort, a crash, a refusal) must
# fail the job instead of reading as "0 errors", and a build that completed but lowered nothing (the WaClient control at zero) fails too.
strict=0
case "${entry}" in zapo-core.ts|zapo-startup.ts) strict=1 ;; esac
wlow=0
if [ "$strict" = 1 ]; then
  [ "$rc" = 0 ] && wlow=$(strings -a "$out.bin" | grep -c "WaClient")
  echo "gate control WaClient: lowered=$wlow" | tee -a "$out.txt"
fi
echo "rc=$rc" >> "$out.txt"
# keep the binary of a successful build (uploaded as its own artifact); drop a partial one
[ "$rc" = 0 ] || rm -f "$out.bin"
echo "$driver: $(tail -1 "$out.txt") errors=$(grep -c ' - error SC' "$out.txt")"
if [ "$strict" = 1 ]; then
  [ "$rc" = 0 ] || { echo "GATE FAIL: the build of $driver exited $rc"; exit "$rc"; }
  [ "$wlow" -gt 0 ] || { echo "GATE FAIL: the build of $driver lowered no WaClient (control at zero)"; exit 3; }
fi
# the compiler's own memory: its resident peak (mem-probe.cjs; the C compiler's children are not in it) and, from the GC
# trace, the largest heap seen before a mark-compact and the largest that survived one.
grep '^compiler: ' "$out.txt"
grep '^HEAPTAP' "$out.txt"
awk '/Mark-Compact/ { for (i = 1; i <= NF; i++) if ($i == "Mark-Compact") { if ($(i+1) + 0 > b) b = $(i+1) + 0; for (k = i; k <= NF; k++) if ($k == "->") { if ($(k+1) + 0 > a) a = $(k+1) + 0 } } }
     END { printf "compiler heap: max %d MB before a mark-compact, max %d MB alive after one\n", b, a }' "$out.txt"
exit 0
