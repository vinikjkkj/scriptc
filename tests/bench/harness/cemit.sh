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
  sed -i 's/^\( *\)if (grantSig() === before)/\1{ const old = new Set(before.split("\\n")); const add = grantSig().split("\\n").filter((x) => !old.has(x)); console.error("DISCOVERY-ROUND added=" + add.length + " " + JSON.stringify(add.slice(0, 40).map((x) => x.slice(0, 300)))); }\n&/' "$f"
done
# CEMIT_CAP=<n>: the candidate stops discovery after n rounds (to see whether the later rounds change any emitted body)
if [ -n "${CEMIT_CAP:-}" ]; then
  f=$(dirname "$(cli_of cand)")/../../compiler/dist/frontend/lowering/lowerer.js
  echo "CEMIT cap=$CEMIT_CAP sites=$(grep -c '? 8 : 3)' "$f")"; sed -i "s/? 8 : 3)/? $CEMIT_CAP : 3)/" "$f"
fi
# CEMIT_GRANTS=1: the candidate prints each struct-view pair it emits (grants.py sums them up)
if [ -n "${CEMIT_GRANTS:-}" ]; then
  f=$(dirname "$(cli_of cand)")/../../compiler/dist/backend/emission/emit-walkers.js
  echo "CEMIT grants sites=$(grep -c 'E.recSrcMaps.set(key, name);' "$f")"
  sed -i '/E.recSrcMaps.set(key, name);/a\        { const a = E.recordsById.get(srcShapeId), b = E.recordsById.get(shapeId); if (a \&\& b) console.error("GRANT " + JSON.stringify({ src: srcShapeId, to: shapeId, view: a.view === true, from: a.fields.map((x) => [x.name, typeKey(x.type)]), toFields: b.fields.map((x) => [x.name, typeKey(x.type)]), toNew: mangleRecordNew(shapeId) })); }' "$f"
fi
progs=$program; be=${CEMIT_BE:-c}; ext=c; [ "$be" = llvm ] && ext=ll
for p in $progs; do
  reps=${CEMIT_REPS:-1}; [ "$program" = rest ] && reps=${CEMIT_REPS:-3}
  for r in $(seq 1 $reps); do
    for side in ${CEMIT_SIDES:-base cand}; do
      o=$BENCH_WORK/out/$p-$side-$r; mkdir -p "$o"; prof=$o/prof.jsonl
      export SCRIPTC_CACHE_DIR=$o/cache SCRIPTC_LOWER_PROFILE=$prof
      SCC_CLI=$(cli_of $side); export SCC_CLI
      if [ "$p" = rest ]; then PATH="$fk:$PATH" bash "$BENCH_DIR/harness/rest-build.sh" "$be" "$o" > "$o/run.log" 2>&1
      elif [ "$p" = zapocore ]; then
        R=$BENCH_WORK/rest; cp "$BENCH_DIR/rest/zapo-core.ts" "$R/"
        ( cd "$R" && PATH="$fk:$PATH" $BENCH_NODE --max-old-space-size=12288 "$SCC_CLI" build zapo-core.ts --provenance-sources --npm-static mysql2 --backend c -o "$o/build-c.bin" ) > "$o/run.log" 2>&1
      else
        bash "$BENCH_DIR/harness/mkbench.sh" "$store" messaging > "$o/mk.log" 2>&1
        PATH="$fk:$PATH" bash "$BENCH_DIR/harness/build.sh" "$store" "$be" "$o" plain > "$o/run.log" 2>&1
      fi
      rounds=$(cat "$o"/*.log | grep -c DISCOVERY-ROUND)
      ms=$(python3 -c 'import json,sys
d={}
for l in open(sys.argv[1]):
    for k,v in json.loads(l).items():
        if k in ("%discovery","%emit-run"): d[k]=d.get(k,0)+v
print(" ".join(f"{k}={v:.0f}" for k,v in sorted(d.items())), f"lowering={sum(d.values()):.0f}")' "$prof" 2>/dev/null)
      all=$o/all.c.txt; : > "$all"; n=0
      for c in $(find "$o" -name "*.$ext" -not -path '*/cache/*' | sort); do cat "$c" >> "$all"; n=$((n+1)); done
      grep -h DISCOVERY-ROUND "$o"/*.log | sed "s/^/CEMIT ROUND $p $side rep=$r /" | cut -c1-6000
      echo "CEMIT TIME $p $side rep=$r rounds=$rounds $ms cfiles=$n bytes=$(wc -c < "$all")"
      [ "$n" = 0 ] && { grep -h -v DISCOVERY "$o"/*.log | tail -15; continue; }
      if [ -n "${CEMIT_GRANTS:-}" ] && [ "$side" = cand ] && [ "$r" = 1 ]; then
        cat "$o"/*.log > "$o/grants.all"; python3 -I "$BENCH_DIR/harness/grants.py" "$o/grants.all" "$all" | sed "s/^/$p /" | cut -c1-700
      fi
      [ "$r" = 1 ] && sed -E "s#$o#/out/X#g" "$all" > "$BENCH_WORK/out/$p-$side.norm.c"
    done
  done
  a=$BENCH_WORK/out/$p-base.norm.c; b=$BENCH_WORK/out/$p-cand.norm.c
  [ -s "$a" ] && [ -s "$b" ] || { echo "CEMIT DIFF $p unmeasured"; continue; }
  # the emitted text is kept: a fault in the comparator then costs a compare job (CEMIT_FROM), not two builds
  for side in base cand; do gzip -c "$BENCH_WORK/out/$p-$side.norm.c" > "$BENCH_WORK/artifacts/$p-$side.norm.c.gz"; done
  CEMIT_BE=$be python3 -I "$BENCH_DIR/harness/fncmp.py" "$a" "$b" "$p" || red=1
done
exit ${red:-0}
