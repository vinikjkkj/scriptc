#!/bin/bash
# cemit.sh <program>: frontend only for both arms (a clang that compiles nothing): discovery rounds, lowering ms, the emitted C and its diff.
. "$BENCH_DIR/harness/env.sh"
program=$1; store=${program#messaging-}
real=$(command -v clang) || { echo "CEMIT no clang"; exit 1; }
fk=$BENCH_WORK/fakecc; mkdir -p "$fk"
cat > "$fk/clang" <<X
#!/bin/bash
c=0; o=
prev=
for a in "\$@"; do
  case \$a in --version|-v|-V|-dumpmachine|-dumpversion|-print-*|--print-*|-E|-###|-dM) exec $real "\$@";; -c) c=1;; esac
  [ "\$prev" = -o ] && o=\$a; prev=\$a
done
if [ \$c = 1 ] && [ -n "\$o" ]; then : > "\$o"; exit 0; fi
exit 1
X
chmod +x "$fk/clang"
cli_of() { if [ "$1" = cand ]; then echo "$WT_DIR/packages/cli/dist/main.js"; else echo "$WT_BASE_DIR/packages/cli/dist/main.js"; fi; }
for side in base cand; do
  f=$(dirname "$(cli_of $side)")/../../compiler/dist/frontend/lowering/lowerer.js
  n=$(grep -c 'if (grantSig() === before)' "$f"); echo "CEMIT $side round-probe sites=$n"
  python3 -I "$BENCH_DIR/harness/roundprobe.py" "$f"
done
# CEMIT_CAP=<n>: the candidate stops discovery after n rounds (to see whether the later rounds change any emitted body)
if [ -n "${CEMIT_CAP:-}" ]; then
  f=$(dirname "$(cli_of cand)")/../../compiler/dist/frontend/lowering/lowerer.js
  echo "CEMIT cap=$CEMIT_CAP sites=$(grep -c '? 8 : 3)' "$f")"; sed -i "s/? 8 : 3)/? $CEMIT_CAP : $CEMIT_CAP)/" "$f"
fi
# CEMIT_GRANTS=1: the candidate prints each struct-view pair it emits (grants.py sums them up)
if [ -n "${CEMIT_GRANTS:-}" ]; then
  f=$(dirname "$(cli_of cand)")/../../compiler/dist/backend/emission/emit-walkers.js
  echo "CEMIT grants sites=$(grep -c 'E.recSrcMaps.set(key, name);' "$f")"
  sed -i '/E.recSrcMaps.set(key, name);/a\        { const a = E.recordsById.get(srcShapeId), b = E.recordsById.get(shapeId); if (a \&\& b) console.error("GRANT " + JSON.stringify({ src: srcShapeId, to: shapeId, view: a.view === true, from: a.fields.map((x) => [x.name, typeKey(x.type)]), toFields: b.fields.map((x) => [x.name, typeKey(x.type)]), toNew: mangleRecordNew(shapeId) })); }' "$f"
fi
# CEMIT_OOBSITES=1: the candidate prints every source site its conversion rule rewrites (static trace, one line per read)
if [ -n "${CEMIT_OOBSITES:-}" ]; then
  f=$(dirname "$(cli_of cand)")/../../compiler/dist/frontend/lowering/lower-exprs.js
  echo "CEMIT oobsites probe=$(grep -c '^function lowerConvertedIndexRead(' "$f")"
  sed -i '/^function lowerConvertedIndexRead(/a\    console.error("OOBSITE " + conv + " " + String(loc.file).replace(/.*\\/(node_modules|provenance|wt|bench-work)\\//, "$1:") + "@" + loc.start);' "$f"
fi
# CEMIT_DUMP=<file in the candidate tree>: print the emitted C of its module body and main, and nothing else
if [ -n "${CEMIT_DUMP:-}" ]; then
  d=$BENCH_WORK/dump; mkdir -p "$d"
  PATH="$fk:$PATH" SCRIPTC_CACHE_DIR=$d/cache $BENCH_NODE "$(cli_of cand)" build "$WT_DIR/$CEMIT_DUMP" --backend c -o "$d/p.bin" > "$d/log" 2>&1
  for c in $(find "$d" -name '*.c' -not -path '*/cache/*'); do
    awk '/^(static )?[^;=]*(sc_f__x25_init_0|sc_f__x25_view|sc_f__x25_[a-z_]*copy[a-z0-9_]*| main)\(.*\{/{p=1} p{print "CEMIT DUMP " $0} /^}/{p=0}' "$c" | head -700
  done
  tail -3 "$d/log"; exit 0
fi
progs=$program; [ "$program" = rest ] && progs="rest zapocore"
progs=${CEMIT_PROGS:-$progs}
# CEMIT_PLANT=1: a program with a known self-holding lift must show in the same listing
if [ -n "${CEMIT_PLANT:-}" ]; then
  for f in "$WT_DIR"/tests/corpus/28234-*.ts; do PATH="$cpath" SCRIPTC_LAYOUT_WHY=1 SCRIPTC_CACHE_DIR=$BENCH_WORK/plantcache $BENCH_NODE "$(cli_of cand)" build "$f" --backend c -o "$BENCH_WORK/plant.bin" 2>&1 | grep "^\[layout\] lift" | sort -u | sed "s/^/CEMIT PLANT /"; done
fi
# CEMIT_REAL=1: the real C compiler runs, so secs= is the whole build (lowering, emit, clang, link); default is the frontend alone
cpath="$fk:$PATH"; [ -n "${CEMIT_REAL:-}" ] && cpath=$PATH
for p in $progs; do
  reps=${CEMIT_REPS:-1}; [ "$program" = rest ] && reps=${CEMIT_REPS:-3}
  for r in $(seq 1 $reps); do
    for side in ${CEMIT_SIDES:-base cand}; do
      o=$BENCH_WORK/out/$p-$side-$r; mkdir -p "$o"; prof=$o/prof.jsonl
      export SCRIPTC_CACHE_DIR=$o/cache SCRIPTC_LOWER_PROFILE=$prof SCRIPTC_LAYOUT_WHY=1
      SCC_CLI=$(cli_of $side); export SCC_CLI
      t0=$(date +%s%3N)
      if [ "$p" = rest ]; then PATH="$cpath" bash "$BENCH_DIR/harness/rest-build.sh" c "$o" > "$o/run.log" 2>&1
      elif [ "$p" = zapocore ]; then
        R=$BENCH_WORK/rest; cp "$BENCH_DIR/rest/zapo-core.ts" "$R/"
        ( cd "$R" && PATH="$cpath" $BENCH_NODE --max-old-space-size=12288 "$SCC_CLI" build zapo-core.ts --provenance-sources --npm-static mysql2 --backend c -o "$o/build-c.bin" ) > "$o/run.log" 2>&1
      else
        bash "$BENCH_DIR/harness/mkbench.sh" "$store" messaging > "$o/mk.log" 2>&1
        PATH="$cpath" bash "$BENCH_DIR/harness/build.sh" "$store" c "$o" plain > "$o/run.log" 2>&1
      fi
      secs=$(( ($(date +%s%3N) - t0) / 1000 ))
      rounds=$(cat "$o"/*.log | grep -c DISCOVERY-ROUND)
      ms=$(python3 -c 'import json,sys
d={}
for l in open(sys.argv[1]):
    for k,v in json.loads(l).items():
        if k in ("%discovery","%emit-run"): d[k]=d.get(k,0)+v
print(" ".join(f"{k}={v:.0f}" for k,v in sorted(d.items())), f"lowering={sum(d.values()):.0f}")' "$prof" 2>/dev/null)
      all=$o/all.c.txt; : > "$all"; n=0
      for c in $(find "$o" -name '*.c' -not -path '*/cache/*' | sort); do cat "$c" >> "$all"; n=$((n+1)); done
      grep -h DISCOVERY-ROUND "$o"/*.log | sed "s/^/CEMIT ROUND $p $side rep=$r /" | cut -c1-6000; grep -c . "$o"/*.log | sed "s/^/CEMIT LOGS $p $side /"
      grep -h "^\[layout\]" "$o"/*.log | sort -u | sed "s/^/CEMIT LAYOUT $p $side /" | cut -c1-900
      grep -h "^OOBSITE" "$o"/*.log | sort -u | sed "s/^/CEMIT $p /"
      echo "CEMIT TIME $p $side rep=$r rounds=$rounds $ms secs=$secs cfiles=$n bytes=$(wc -c < "$all")"
      [ "$n" = 0 ] && { grep -h -v DISCOVERY "$o"/*.log | tail -15; continue; }
      if [ -n "${CEMIT_GRANTS:-}" ] && [ "$side" = cand ] && [ "$r" = 1 ]; then
        cat "$o"/*.log > "$o/grants.all"; python3 -I "$BENCH_DIR/harness/grants.py" "$o/grants.all" "$all" | sed "s/^/$p /" | cut -c1-700
      fi
      [ "$r" = 1 ] && sed -E "s#$o#/out/X#g" "$all" > "$BENCH_WORK/out/$p-$side.norm.c"
    done
  done
  a=$BENCH_WORK/out/$p-base.norm.c; b=$BENCH_WORK/out/$p-cand.norm.c
  [ -s "$a" ] && [ -s "$b" ] || { echo "CEMIT DIFF $p unmeasured"; continue; }
  python3 "$BENCH_DIR/harness/fncmp.py" "$a" "$b" "$p"
  for side in base cand; do
    f=$BENCH_WORK/out/$p-$side.norm.c
    echo "CEMIT TRAPS $p $side sites=$(grep -c 'scr_throw_error_msg_code(.*"SC9004")' "$f") sha=$(sha256sum < "$f" | cut -c1-16)"
    grep -o 'scr_throw_error_msg_code(.*"SC9004")' "$f" | sed -E 's/^scr_throw_error_msg_code\([A-Z_]+, "//; s/", [0-9]+, "SC9004"\)$//' | sed -E "s/'[^']{40,}'/'T'/g" | sort | uniq -c | sort -rn | sed "s/^/CEMIT TRAP $p $side /" | cut -c1-400
  done
done
