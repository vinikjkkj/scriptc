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
  sed -i 's/^\( *\)if (grantSig() === before)/\1console.error("DISCOVERY-ROUND");\n&/' "$f"
done
progs=$program; [ "$program" = rest ] && progs="rest zapocore"
for p in $progs; do
  reps=1; [ "$program" = rest ] && reps=3
  for r in $(seq 1 $reps); do
    for side in base cand; do
      o=$BENCH_WORK/out/$p-$side-$r; mkdir -p "$o"; prof=$o/prof.jsonl
      export SCRIPTC_CACHE_DIR=$o/cache SCRIPTC_LOWER_PROFILE=$prof
      SCC_CLI=$(cli_of $side); export SCC_CLI
      if [ "$p" = rest ]; then PATH="$fk:$PATH" bash "$BENCH_DIR/harness/rest-build.sh" c "$o" > "$o/run.log" 2>&1
      elif [ "$p" = zapocore ]; then
        R=$BENCH_WORK/rest; cp "$BENCH_DIR/rest/zapo-core.ts" "$R/"
        ( cd "$R" && PATH="$fk:$PATH" $BENCH_NODE --max-old-space-size=12288 "$SCC_CLI" build zapo-core.ts --provenance-sources --npm-static mysql2 --backend c -o "$o/build-c.bin" ) > "$o/run.log" 2>&1
      else
        bash "$BENCH_DIR/harness/mkbench.sh" "$store" messaging > "$o/mk.log" 2>&1
        PATH="$fk:$PATH" bash "$BENCH_DIR/harness/build.sh" "$store" c "$o" plain > "$o/run.log" 2>&1
      fi
      rounds=$(cat "$o"/*.log | grep -c DISCOVERY-ROUND)
      ms=$(python3 -c 'import json,sys
d={}
for l in open(sys.argv[1]):
    for k,v in json.loads(l).items():
        if k in ("%discovery","%emit-run"): d[k]=d.get(k,0)+v
print(" ".join(f"{k}={v:.0f}" for k,v in sorted(d.items())), f"lowering={sum(d.values()):.0f}")' "$prof" 2>/dev/null)
      c=$(find "$o" -name '*.c' -size +1M | head -1)
      echo "CEMIT TIME $p $side rep=$r rounds=$rounds $ms c=${c##*/}"
      [ -z "$c" ] && { grep -h -v DISCOVERY "$o"/*.log | tail -15; continue; }
      if [ "$r" = 1 ]; then
        sed -E 's/\b(sc_t|sc_ul|sc_l_|sc_lbl)[0-9]+/\1N/g; s#/out/[^/ ]*-(base|cand)-[0-9]+/#/out/X/#g' "$c" > "$BENCH_WORK/out/$p-$side.norm.c"
      fi
    done
  done
  a=$BENCH_WORK/out/$p-base.norm.c; b=$BENCH_WORK/out/$p-cand.norm.c
  [ -s "$a" ] && [ -s "$b" ] || { echo "CEMIT DIFF $p unmeasured"; continue; }
  echo "CEMIT DIFF $p lines base=$(wc -l < "$a") cand=$(wc -l < "$b") changed=$(diff "$a" "$b" | grep -c '^[<>]')"
  diff "$a" "$b" | head -60 | cut -c1-200 | sed "s/^/CEMIT D $p /"
  for side in base cand; do
    python3 - "$BENCH_WORK/out/$p-$side.norm.c" "$p $side" <<'PY'
import re,sys
t=open(sys.argv[1],errors='replace').read()
for m in re.finditer(r'^[^\n;]*\b(sc_\w*(?:readLive|getGroupMetadata|getChatMetadata)\w*)\([^;\n]*\) \{',t,re.M):
    body=t[m.start():t.find('\n}\n',m.start())]
    print('CEMIT FN',sys.argv[2],m[1][:90],'dc=%d td=%d narrow=%d rsm=%d'%tuple(len(re.findall(x,body)) for x in (r'\bsc_dc_\w+\(',r'\bsc_td_\w+\(',r'view_narrow\w*\(',r'\bsc_rsm_\w+_view\(')))
PY
  done
done
