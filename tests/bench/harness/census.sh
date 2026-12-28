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
LIMIT=${CENSUS_LIMIT:-1500}
limited() { # <name> <log> <cmd...>: run the command under a time limit; on expiry say what ran and where the log stopped
  local n=$1 log=$2; shift 2
  echo "CENSUS STEP $n start $(date -u +%T)"
  ( sleep $((LIMIT - 30)); echo "CENSUS SLOW $n after $((LIMIT - 30)) s"; ps -eo etime,pcpu,rss,args --sort=-pcpu | head -8 | cut -c1-300 | sed "s/^/CENSUS PS /" ) & local w=$!
  timeout -k 20 "$LIMIT" "$@"; local rc=$?
  pkill -P $w 2>/dev/null; kill $w 2>/dev/null
  echo "CENSUS STEP $n rc=$rc $(date -u +%T)"
  [ $rc = 124 ] || [ $rc = 137 ] && { tail -15 "$log" | cut -c1-300 | sed "s/^/CENSUS TAIL $n /"; find "$(dirname "$log")" -name '*.log' -exec tail -n 5 {} + | cut -c1-300 | sed "s/^/CENSUS TAILALL $n /"; }
  return 0
}
report() { # <name> <jsonl> <log>
  echo "CENSUS BUILT $1 errors=$(grep -cE 'error SC[0-9]+' "$3") rows=$(wc -l < "$2" 2>/dev/null)"
  grep -m3 -E 'error SC[0-9]+' "$3" | cut -c1-300 | sed "s/^/CENSUS ERR $1 /"
  [ -s "$2" ] && $BENCH_NODE "$BENCH_DIR/harness/census.mjs" "$1" "$2"
}
one() { # <name> <dir> <entry> <flags...>
  local n=$1 d=$2 e=$3; shift 3
  local o=$BENCH_WORK/census/$n; mkdir -p "$o"
  ( cd "$d" && SCRIPTC_WIDTH_CENSUS=$o/c.jsonl SCRIPTC_CACHE_DIR=$o/cache timeout -k 20 "$LIMIT" $BENCH_NODE --max-old-space-size=12288 "$SCC_CLI" build "$e" --provenance-sources "$@" -o "$o/bin" ) > "$o/log" 2>&1
  echo "CENSUS STEP $n rc=$? $(date -u +%T)"
  report "$n" "$o/c.jsonl" "$o/log"
}
if [ "$program" = rest ]; then
  # CENSUS_ONLY = rest | zapo-core | zapo-startup | mysql2 | pg | ioredis | mongodb: one build per job (about 22 min each)
  want() { [ -z "${CENSUS_ONLY:-}" ] || [ "$CENSUS_ONLY" = "$1" ]; }
  R=$BENCH_WORK/rest
  if want rest; then
    o=$BENCH_WORK/census/rest; mkdir -p "$o"
    SCRIPTC_WIDTH_CENSUS=$o/c.jsonl SCRIPTC_CACHE_DIR=$o/cache limited rest "$o/log" bash "$BENCH_DIR/harness/rest-build.sh" c "$o" > "$o/log.out" 2>&1
    cp "$o/log.out" "$o/log"; grep "^CENSUS" "$o/log.out"; cat "$o"/*.build.log >> "$o/log" 2>/dev/null
    report rest "$o/c.jsonl" "$o/log"
  fi
  if [ ! -d "$R/node_modules" ]; then
    mkdir -p "$R"; cp $BENCH_ROOT/tests/driver-rigs/package.json $BENCH_ROOT/tests/driver-rigs/pnpm-lock.yaml $BENCH_ROOT/tests/driver-rigs/tsconfig.json "$R/"
    ( cd "$R" && pnpm install --frozen-lockfile --ignore-workspace --ignore-scripts --config.strict-dep-builds=false )
  fi
  cp "$BENCH_DIR"/census-entries/*.ts "$R/"
  want zapo-core && one zapo-core "$R" zapo-core.ts --npm-static mysql2 --backend c
  want zapo-startup && one zapo-startup "$R" zapo-startup.ts --npm-static mysql2 --backend c
  want mysql2 && one mysql2 "$R" mysql-entry.ts --npm-static mysql2 --backend c
  want pg && one pg "$R" pg-entry.ts --backend c
  want ioredis && one ioredis "$R" redis-entry.ts --backend c
  want mongodb && one mongodb "$R" mongo-entry.ts --backend c
else
  store=${program#messaging-}
  bash "$BENCH_DIR/harness/mkbench.sh" "$store" messaging > "$BENCH_WORK/mk.log" 2>&1
  o=$BENCH_WORK/census/$program; mkdir -p "$o"
  SCRIPTC_WIDTH_CENSUS=$o/c.jsonl SCRIPTC_CACHE_DIR=$o/cache limited "$program" "$o/run.log" bash "$BENCH_DIR/harness/build.sh" "$store" c "$o" plain > "$o/run.log" 2>&1
  grep "^CENSUS" "$o/run.log"
  cat "$o"/*.log > "$o/all.log"
  report "$program" "$o/c.jsonl" "$o/all.log"
fi
# the plant, in every program: a narrowed flow and a checked cast that both lose a member; a run that does not list both is void
p=$BENCH_WORK/plant; mkdir -p "$p"
cat > "$p/plant.ts" <<'P'
interface Wide { a: number; plantedExtra: number }
interface Narrow { a: number }
interface CastTarget { plantedCast: number }
const w: Wide = { a: 1, plantedExtra: 2 };
function f(): Narrow { return w; }
console.log(Object.keys(f()).join());
const parsed: CastTarget = JSON.parse('{"plantedCast":1,"more":2}');
console.log(parsed.plantedCast);
P
one PLANT "$p" plant.ts --backend c
