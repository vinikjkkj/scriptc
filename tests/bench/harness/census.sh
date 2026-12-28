#!/bin/bash
# census.sh <program>: every record width copy the candidate compiler makes, per program (frontend only; a clang that compiles nothing).
. "$BENCH_DIR/harness/env.sh"
program=$1
real=$(command -v clang) || { echo "CENSUS no clang"; exit 1; }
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
export PATH="$fk:$PATH" SCC_CLI="$WT_DIR/packages/cli/dist/main.js"
report() { # <name> <jsonl> <log>
  echo "CENSUS BUILT $1 errors=$(grep -cE 'error SC[0-9]+' "$3") rows=$(wc -l < "$2" 2>/dev/null)"
  grep -m3 -E 'error SC[0-9]+' "$3" | cut -c1-300 | sed "s/^/CENSUS ERR $1 /"
  [ -s "$2" ] && $BENCH_NODE "$BENCH_DIR/harness/census.mjs" "$1" "$2"
}
one() { # <name> <dir> <entry> <flags...>
  local n=$1 d=$2 e=$3; shift 3
  local o=$BENCH_WORK/census/$n; mkdir -p "$o"
  ( cd "$d" && SCRIPTC_WIDTH_CENSUS=$o/c.jsonl SCRIPTC_CACHE_DIR=$o/cache $BENCH_NODE --max-old-space-size=12288 "$SCC_CLI" build "$e" --provenance-sources "$@" -o "$o/bin" ) > "$o/log" 2>&1
  report "$n" "$o/c.jsonl" "$o/log"
}
if [ "$program" = rest ]; then
  o=$BENCH_WORK/census/rest; mkdir -p "$o"
  SCRIPTC_WIDTH_CENSUS=$o/c.jsonl SCRIPTC_CACHE_DIR=$o/cache bash "$BENCH_DIR/harness/rest-build.sh" c "$o" > "$o/log" 2>&1
  report rest "$o/c.jsonl" "$o/log"
  R=$BENCH_WORK/rest; cp "$BENCH_DIR"/census-entries/*.ts "$R/"
  one zapo-core "$R" zapo-core.ts --npm-static mysql2 --backend c
  one zapo-startup "$R" zapo-startup.ts --npm-static mysql2 --backend c
  one mysql2 "$R" mysql-entry.ts --npm-static mysql2 --backend c
  one pg "$R" pg-entry.ts --backend c
  one ioredis "$R" redis-entry.ts --backend c
  one mongodb "$R" mongo-entry.ts --backend c
else
  store=${program#messaging-}
  bash "$BENCH_DIR/harness/mkbench.sh" "$store" messaging > "$BENCH_WORK/mk.log" 2>&1
  o=$BENCH_WORK/census/$program; mkdir -p "$o"
  SCRIPTC_WIDTH_CENSUS=$o/c.jsonl SCRIPTC_CACHE_DIR=$o/cache bash "$BENCH_DIR/harness/build.sh" "$store" c "$o" plain > "$o/run.log" 2>&1
  cat "$o"/*.log > "$o/all.log"
  report "$program" "$o/c.jsonl" "$o/all.log"
  if [ "$program" = messaging-memory ]; then
    p=$BENCH_WORK/plant; mkdir -p "$p"
    cat > "$p/plant.ts" <<'P'
interface Wide { a: number; plantedExtra: number }
interface Narrow { a: number }
const w: Wide = { a: 1, plantedExtra: 2 };
function f(): Narrow { return w; }
console.log(Object.keys(f()).join());
const parsed: Narrow = JSON.parse('{"a":1,"plantedCast":2}');
console.log(Object.keys(parsed).join());
P
    one PLANT "$p" plant.ts --backend c
  fi
fi
