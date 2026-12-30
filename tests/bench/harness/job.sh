#!/bin/bash
# job.sh <program>: everything one bench job does after the zapo tree is fetched (the workflow calls it; so can a box).
# Env in: WT_DIR (candidate tree, built), WT_BASE_DIR (optional base tree, built), BACKEND, VARIANTS (plain/census), REPS, NODE_REF, IR (callgrind messages, 0 = off),
#         MASSIF (massif messages, 0 = off), LAYOUT (none | order: instrumented build -> run once with SIGUSR1 where the work starts -> order.txt -> ordered build, A/B'd against plain),
#         EXTRA_ENV ("K=V;K=V", exported for the build AND the run; @LAB@ = the candidate tree, @OUT@ = the artifacts dir, @BENCHSRC@ = the repo root of the dispatched ref).
#         REPORT_TOP (functions per arm echoed to the log by report.mjs, default 40, 0 = off), PERF (1 = perf record per arm).
# Everything a run writes goes under $BENCH_WORK: out/<side>/ (logs, binaries), result/ (pmon, smaps, stdout/stderr, summary.md), artifacts/ (layout files and anything extra_env points at).
set -u
. "$(dirname "${BASH_SOURCE[0]}")/env.sh"
program=${1:?program}
ART=$BENCH_WORK/artifacts; mkdir -p "$ART" "$BENCH_WORK/out" "$BENCH_WORK/result"
LAB=${WT_DIR:?}
BACKEND=${BACKEND:-c}; VARIANTS=${VARIANTS:-plain}; VARIANTS=${VARIANTS//,/ }; REPS=${REPS:-3}; LAYOUT=${LAYOUT:-none}
# extra_env: K=V pairs separated by ';', never evaluated; the key must be a plain identifier
IFS=';' read -ra _kv <<< "${EXTRA_ENV:-}"
for _p in "${_kv[@]}"; do
  [ -z "$_p" ] && continue
  _k=${_p%%=*}; _v=${_p#*=}
  [[ "$_k" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || { echo "extra_env: bad key '$_k'"; exit 2; }
  _v=${_v//@LAB@/$LAB}; _v=${_v//@OUT@/$ART}; _v=${_v//@BENCHSRC@/$BENCH_ROOT}
  export "$_k=$_v"; echo "extra_env: $_k=$_v"
done
cli_of() { if [ "$1" = cand ]; then echo "$WT_DIR/packages/cli/dist/main.js"; else echo "$WT_BASE_DIR/packages/cli/dist/main.js"; fi; }
sides=(base cand); [ -z "${WT_BASE_DIR:-}" ] && sides=(cand)
summary() { # <result-dir>
  { echo "### $program ($BACKEND, layout=$LAYOUT)"; echo "candidate \`$(cat "$GITHUB_WORKSPACE/wt.sha" 2>/dev/null)\`$( [ -f "$GITHUB_WORKSPACE/wt-base.sha" ] && echo " base \`$(cat "$GITHUB_WORKSPACE/wt-base.sha")\`")"; echo; cat "$1/summary.md"; echo; echo '```'; cat "$BENCH_WORK"/out/*/build-summary.txt 2>/dev/null; echo '```'; } >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
}
report() { # <result-dir>: top-N callgrind functions, non-collector Ir, cpu/wall medians vs Node, perf leaves; never fails the job
  [ "${REPORT_TOP:-40}" = 0 ] && return 0
  $BENCH_NODE "$BENCH_DIR/harness/report.mjs" "$1" --top "${REPORT_TOP:-40}" || echo "report.mjs failed (rc $?)"
}
arms=()
# ORDER=build|run (lab, ram10): plain against a --pgo build of the same sources; the order is recorded by --pgo-run on a training chat of other contacts
if [ -n "${ORDER:-}" ]; then
  o=$BENCH_WORK/out/cand; store=${program#messaging-}; mkdir -p "$o" "$ART"
  cli=$(cli_of cand)
  if [ "$program" != rest ]; then
    bash "$BENCH_DIR/harness/mkbench.sh" "$store" messaging || exit 1
    $BENCH_NODE "$BENCH_DIR/harness/ladder-pace.mjs" "$TREE/packages/fake-server/bench-messaging-$store" || exit 1
  fi
  if [ "$ORDER" = build ]; then
    # a failed clang run is a node exception whose stderr node truncates: print it whole, then the lines that say why
    printf "import util from 'node:util'\nutil.inspect.defaultOptions.maxStringLength = Infinity\n" > "$ART/full.mjs"
    export NODE_OPTIONS="--import $ART/full.mjs"
    why() { grep -nE 'error:|ld\.lld|undefined (symbol|reference)|^pgo:|^TRAIN|scriptc:|error SC' "$o"/*.build.log | grep -v ' warning: ' | head -60 | cut -c1-600; }
    plain_build() { # <cli side> <outdir>
      if [ "$program" = rest ]; then SCC_CLI=$(cli_of $1) bash "$BENCH_DIR/harness/rest-build.sh" "$BACKEND" "$2"
      else SCC_CLI=$(cli_of $1) bash "$BENCH_DIR/harness/build.sh" "$store" "$BACKEND" "$2" plain; fi
    }
    cfiles() { (cd "$o" && find . -maxdepth 2 \( -name '*.c' -o -name '*.h' -o -name '*.ll' \) | sort); }
    # a training run needs its database: the postgres service starts without it
    if [ "$program" != rest ] && [ "${SIDE:?}" != plain ]; then $BENCH_NODE "$BENCH_DIR/harness/resetdb.mjs" "$store" || exit 3; fi
    if [ "${SIDE:?}" = plain ]; then
      # with a base: the emitted text of a build without a layout order, base against candidate, in the same directory
      if [ -n "${WT_BASE_DIR:-}" ]; then
        keep=$BENCH_WORK/base-text; mkdir -p "$keep"
        SCRIPTC_CACHE_DIR=$BENCH_WORK/cache-base plain_build base "$o" || { why; exit 1; }
        files=$(cfiles); [ -n "$files" ] || { echo "CSAME-FAIL $program: the base build left no emitted text"; exit 1; }
        for f in $files; do mkdir -p "$keep/$(dirname "$f")"; mv "$o/$f" "$keep/$f"; done
      fi
      SCRIPTC_CACHE_DIR=$BENCH_WORK/cache-cand plain_build cand "$o" || { why; exit 1; }
      if [ -n "${WT_BASE_DIR:-}" ]; then
        verdict=SAME; [ "$(cfiles)" = "$files" ] || verdict=DIFF-FILES
        for f in $files; do cmp "$keep/$f" "$o/$f" || verdict=DIFF; echo "CSAME-FILE $f base=$(sha256sum < "$keep/$f" | cut -c1-16) cand=$(sha256sum < "$o/$f" | cut -c1-16) bytes=$(stat -c %s "$o/$f")"; done
        echo "CSAME $program $verdict files=$(echo $files | wc -w)"
        [ "$verdict" = SAME ] || exit 1
      fi
    elif [ "$SIDE" = rec ]; then
      # the product command, and a plain build of the same compiler on the SAME machine for the build bar; separate caches
      if [ "$program" = rest ]; then entrydir=$BENCH_WORK/rest; entry=zapo-rest-mysql; bin=$o/zapo-rest-mysql-$BACKEND.bin; else entrydir=$TREE/packages/fake-server/bench-messaging-$store; entry=messaging.bench; bin=$o/messaging-$store-$BACKEND.bin; fi
      SCRIPTC_CACHE_DIR=$BENCH_WORK/cache-plain plain_build cand "$o" || { why; exit 1; }
      secs_of() { grep -h '^rc=0 secs=' $1 | tail -1 | sed 's/.*secs=\([0-9]*\).*/\1/'; }
      p_s=$(secs_of "$(ls "$o"/*.build.log)"); mv "$(ls "$o"/*.build.log)" "$ART/plain-of-rec.log"; rm -- "$bin"
      # is the emitter stable: the program text of the plain build against the text of --pgo-run's first build (separate caches)
      mkdir -p "$ART/ll"; lls=$(find "$o" -name '*.ll' | sort); [ -n "$lls" ] || { echo "no .ll"; exit 1; }
      for f in $lls; do cp "$f" "$ART/ll/plain-$(basename "$f")"; done
      export TMPDIR=$BENCH_WORK/tmpw SCRIPTC_CACHE_DEBUG=1; mkdir -p "$TMPDIR"; : > "$ART/du.log"
      ( while :; do du -sk "$TMPDIR"/scriptc-pgo-*/units 2>/dev/null | awk '{print $1}'; sleep 3; done >> "$ART/du.log" ) & sampler=$!
      if [ "$program" = rest ]; then
        printf '#!/bin/bash\ncd %q && exec env LAB_KIND=train REST_APPDIR=%q ZAPO_FAKE_SERVER=%q %q --import tsx %q "$SCR_PGO_BIN" %q\n' "$TREE" "$BENCH_WORK/rest" "$TREE/packages/fake-server" "$BENCH_NODE" "$BENCH_DIR/harness/rest-pace.mts" "$ART" > "$ART/train.sh"
      else
        printf '#!/bin/bash\ncd %q && exec env LAB_TRAIN=1 LAB_CHAT=est ZAPO_BENCH_SCENARIOS=send_1to1,recv_1to1 ZAPO_BENCH_CONTACTS=10 ZAPO_BENCH_STORE=%q ZAPO_BENCH_JSON=1 "$SCR_PGO_BIN"\n' "$TREE" "$store" > "$ART/train.sh"
      fi
      chmod +x "$ART/train.sh"
      pgo="--pgo-run $ART/train.sh --pgo-signal TRAIN-WARM --pgo-timeout 600"
      if [ "$program" = rest ]; then
        SCRIPTC_CACHE_DIR=$BENCH_WORK/cache-pgo SCC_CLI=$cli EXTRA_ARGS="$pgo" bash "$BENCH_DIR/harness/rest-build.sh" "$BACKEND" "$o" -rec || { why; exit 1; }
      else
        SCRIPTC_CACHE_DIR=$BENCH_WORK/cache-pgo SCC_CLI=$cli EXTRA_ARGS="$pgo" bash "$BENCH_DIR/harness/build.sh" "$store" "$BACKEND" "$o" plain -rec || { why; exit 1; }
      fi
      kill $sampler 2>/dev/null || true; unset SCRIPTC_CACHE_DEBUG
      echo "KEPTPEAK $program kB=$(sort -n "$ART/du.log" | tail -1) leftover=$(find "$TMPDIR" -maxdepth 1 -name 'scriptc-pgo-*' | wc -l)"; unset TMPDIR
      grep -h 'scriptc: compiler implementation\|early cache' "$o"/*-rec.build.log | cut -c1-200 | head -6
      for f in $lls; do
        k="$ART/ll/plain-$(basename "$f")"
        if cmp -s "$k" "$f"; then echo "EMITTED $program SAME $(basename "$f") $(sha256sum < "$f" | cut -c1-16)"; rm "$k"
        else
          echo "EMITTED $program DIFF $(basename "$f") plain=$(sha256sum < "$k" | cut -c1-16) pgo=$(sha256sum < "$f" | cut -c1-16)"
          diff "$k" "$f" | head -12 | cut -c1-300 || true
          n=$(cmp "$k" "$f" | awk '{print $NF}'); head -n "${n:-1}" "$k" | grep '^define' | tail -1 | cut -c1-200
          cp "$f" "$ART/ll/pgo-$(basename "$f")"; gzip -f "$ART/ll/"*"$(basename "$f")"
        fi
      done
      grep -hE '^pgo:|^scr_record|^TRAIN|layout order|^rc=' "$o"/*-rec.build.log | head -20
      grep -qE '^pgo: [1-9][0-9]* program unit\(s\) linked from the first build, 0 compiled again' "$o"/*-rec.build.log || { echo "the second link compiled a unit, or the recorder path was not taken"; exit 1; }
      ! grep -q 'instrumented build instead' "$o"/*-rec.build.log || { echo "fell back"; exit 1; }
      r_s=$(secs_of "$(ls "$o"/*-rec.build.log)")
      [ -n "$p_s" ] && [ -n "$r_s" ] || { echo "no build time in the logs"; exit 1; }
      echo "RECWALL $program backend=$BACKEND plain_s=$p_s pgo_run_s=$r_s extra_pct=$(( 100 * (r_s - p_s) / p_s )) (one machine, training included)"
      cp "$entrydir/$entry.scriptc-order.txt" "$ART/order-rec.txt" || exit 1
      echo "ORDERFILE rec $program functions=$(grep -vcE '^\s*(#|$)' "$ART/order-rec.txt")"
      # the relinked binary against the normal path with the same order file
      recbin=${bin%.bin}-rec.bin
      if [ "$program" = rest ]; then
        SCRIPTC_CACHE_DIR=$BENCH_WORK/cache-again SCC_CLI=$cli EXTRA_ARGS="--layout-order $ART/order-rec.txt" bash "$BENCH_DIR/harness/rest-build.sh" "$BACKEND" "$o" -again || { why; exit 1; }
      else
        SCRIPTC_CACHE_DIR=$BENCH_WORK/cache-again SCC_CLI=$cli EXTRA_ARGS="--layout-order $ART/order-rec.txt" bash "$BENCH_DIR/harness/build.sh" "$store" "$BACKEND" "$o" plain -again || { why; exit 1; }
      fi
      python3 -I "$BENCH_DIR/harness/secs.py" "$recbin" "${bin%.bin}-again.bin" || exit 1
      rm -- "${bin%.bin}-again.bin"; rm -f "$o"/build-*-again.bin "$o"/build/*-again.bin; mv "$o"/*-again.build.log "$ART/again.log"
      # LAB (pgodefault): a plain build of a project that states its training command, with the order file fresh: no run, plain's time
      if [ -n "${CFGBUILD:-}" ]; then
        $BENCH_NODE -e 'const fs=require("fs"),path=require("path");let d=process.argv[1];while(!fs.existsSync(path.join(d,"package.json")))d=path.dirname(d);const f=path.join(d,"package.json"),j=JSON.parse(fs.readFileSync(f));j.scriptc={pgoRun:process.argv[2]};fs.writeFileSync(f,JSON.stringify(j,null,2));console.log("CFGFILE",f)' "$entrydir" "$ART/train.sh"
        if [ "$program" = rest ]; then
          SCRIPTC_PGO_TTY=1 SCRIPTC_CACHE_DIR=$BENCH_WORK/cache-cfg SCC_CLI=$cli bash "$BENCH_DIR/harness/rest-build.sh" "$BACKEND" "$o" -cfg || { why; exit 1; }
        else
          SCRIPTC_PGO_TTY=1 SCRIPTC_CACHE_DIR=$BENCH_WORK/cache-cfg SCC_CLI=$cli bash "$BENCH_DIR/harness/build.sh" "$store" "$BACKEND" "$o" plain -cfg || { why; exit 1; }
        fi
        ! grep -qE '^pgo: |running the training command|stale|gave no order' "$o"/*-cfg.build.log || { grep -E '^pgo:|scriptc:' "$o"/*-cfg.build.log; echo "a fresh file started a run"; exit 1; }
        grep -q 'layout order applied' "$o"/*-cfg.build.log || { echo "the order file was not applied"; exit 1; }
        c_s=$(secs_of "$(ls "$o"/*-cfg.build.log)")
        echo "CFGWALL $program plain_s=$p_s fresh_file_s=$c_s extra_pct=$(( 100 * (c_s - p_s) / p_s ))"
        rm -f -- "${bin%.bin}-cfg.bin"; mv "$o"/*-cfg.build.log "$ART/cfg.log"
      fi
    else
      # as a user records it: no --layout-order-out, the file goes beside the entry
      export SCRIPTC_PGO_PLANT=ptrace # today's path, on a compiler that would otherwise record from outside
      pgo="--pgo --pgo-run $ART/train.sh --pgo-signal TRAIN-WARM --pgo-timeout 600"
      if [ "$program" = rest ]; then entrydir=$BENCH_WORK/rest; entry=zapo-rest-mysql; else entrydir=$TREE/packages/fake-server/bench-messaging-$store; entry=messaging.bench; fi
      if [ "$program" = rest ]; then
        printf '#!/bin/bash\ncd %q && exec env LAB_KIND=train REST_APPDIR=%q ZAPO_FAKE_SERVER=%q %q --import tsx %q "$SCR_PGO_BIN" %q\n' "$TREE" "$BENCH_WORK/rest" "$TREE/packages/fake-server" "$BENCH_NODE" "$BENCH_DIR/harness/rest-pace.mts" "$ART" > "$ART/train.sh"
        chmod +x "$ART/train.sh"
        SCC_CLI=$cli EXTRA_ARGS="$pgo" bash "$BENCH_DIR/harness/rest-build.sh" "$BACKEND" "$o" -ordered || { why; exit 1; }
      else
        printf '#!/bin/bash\ncd %q && exec env LAB_TRAIN=1 LAB_CHAT=est ZAPO_BENCH_SCENARIOS=send_1to1,recv_1to1 ZAPO_BENCH_CONTACTS=10 ZAPO_BENCH_STORE=%q ZAPO_BENCH_JSON=1 "$SCR_PGO_BIN"\n' "$TREE" "$store" > "$ART/train.sh"
        chmod +x "$ART/train.sh"
        SCC_CLI=$cli EXTRA_ARGS="$pgo" bash "$BENCH_DIR/harness/build.sh" "$store" "$BACKEND" "$o" plain -ordered || { why; exit 1; }
      fi
      grep -E '^pgo:|^TRAIN|layout order|^rc=' "$o"/*-ordered.build.log | head -20
      grep -q 'instrumented build instead' "$o"/*-ordered.build.log || { echo "the pgo side took the recorder path"; exit 1; }
      cp "$entrydir/$entry.scriptc-order.txt" "$ART/order.txt" || exit 1
      echo "PGOCMD scriptc build $entry.ts ... --backend $BACKEND $pgo"; echo "TRAINSH:"; cat "$ART/train.sh"
      echo "ORDERFILE $program functions=$(grep -vcE '^\s*(#|$)' "$ART/order.txt") bytes=$(stat -c %s "$ART/order.txt")"; head -5 "$ART/order.txt"
    fi
    grep -E '^rc=' "$o"/*.build.log
    ls -l "$o"/*.bin
    exit 0
  fi
  if [ "$ORDER" = parity ]; then
    R=$BENCH_WORK/result
    if [ "$program" = rest ]; then
      SCC_CLI=$cli INSTALL_ONLY=1 bash "$BENCH_DIR/harness/rest-build.sh" "$BACKEND" "$o" || exit 1
      plain=$o/zapo-rest-mysql-$BACKEND.bin; ord=$o/zapo-rest-mysql-$BACKEND-ordered.bin; rec=$o/zapo-rest-mysql-$BACKEND-rec.bin; chmod +x "$plain" "$ord" "$rec"
      $BENCH_NODE "$BENCH_DIR/harness/rest-run.mjs" --out "$R/parity" --reps 3 "plain:$plain" "ordered:$ord" "rec:$rec" 2>&1 | tee "$BENCH_WORK/result-summary.txt"
      $BENCH_NODE -e 'const r=require(process.argv[1]);for(const x of r.runs)console.log("PARITYRUN",x.label,x.rep,"exit="+x.exit,x.parity,x.fp)' "$R/parity/results.json" | tee -a "$BENCH_WORK/result-summary.txt"
      exit 0
    fi
    plain=$o/messaging-$store-$BACKEND.bin; ord=$o/messaging-$store-$BACKEND-ordered.bin; rec=$o/messaging-$store-$BACKEND-rec.bin; chmod +x "$plain" "$ord" "$rec"
    bad=0
    for dir in send recv; do
      ref=
      for arm in node node plain ordered rec; do
        $BENCH_NODE "$BENCH_DIR/harness/resetdb.mjs" "$store" || exit 3
        case $arm in node) cmd=($BENCH_NODE --expose-gc --import tsx "packages/fake-server/bench-messaging-$store/messaging.bench.ts");; plain) cmd=("$plain");; rec) cmd=("$rec");; *) cmd=("$ord");; esac
        out=$(cd "$TREE" && LAB_PARITY=1 LAB_COUNT=60 LAB_GAP=100 LAB_DIR=$dir LAB_CHAT=est LAB_WARM=10 LAB_SETTLE_S=1 LAB_IDLE_S=0 LAB_AFTER_S=0 ZAPO_BENCH_SCENARIOS=send_1to1,recv_1to1 ZAPO_BENCH_CONTACTS=5 ZAPO_BENCH_STORE=$store ZAPO_BENCH_JSON=1 timeout 600 "${cmd[@]}" 2>&1); rc=$?
        line=$(grep -E '^PARITY ' <<< "$out" | head -1); [ -n "$ref" ] || ref=$line
        v=SAME; { [ $rc = 0 ] && [ -n "$line" ] && [ "$line" = "$ref" ]; } || { v=DIFF; bad=1; grep -iE 'error|timeout' <<< "$out" | head -5; }
        echo "PARITYRUN $program $dir $arm exit=$rc $v $line"
      done
    done 2>&1 | tee "$BENCH_WORK/result-summary.txt"
    exit 0
  fi
  if [ "$program" = rest ]; then
    SCC_CLI=$cli INSTALL_ONLY=1 bash "$BENCH_DIR/harness/rest-build.sh" "$BACKEND" "$o" || exit 1
    plain=$o/zapo-rest-mysql-$BACKEND.bin; export ORD_BIN=$o/zapo-rest-mysql-$BACKEND-ordered.bin REC_BIN=$o/zapo-rest-mysql-$BACKEND-rec.bin; chmod +x "$plain" "$ORD_BIN" "$REC_BIN"
    ( cd "$TREE" && LAB_KIND=order REST_APPDIR=$BENCH_WORK/rest ZAPO_FAKE_SERVER=$TREE/packages/fake-server $BENCH_NODE --import tsx "$BENCH_DIR/harness/rest-pace.mts" "$plain" "$BENCH_WORK/result" ) 2>&1 | tee "$BENCH_WORK/result-summary.txt"; exit ${PIPESTATUS[0]}
  fi
  export PLAIN_BIN=$o/messaging-$store-$BACKEND.bin ORD_BIN=$o/messaging-$store-$BACKEND-ordered.bin REC_BIN=$o/messaging-$store-$BACKEND-rec.bin; chmod +x "$PLAIN_BIN" "$ORD_BIN" "$REC_BIN"
  $BENCH_NODE "$BENCH_DIR/harness/order.mjs" "$program" "$BENCH_WORK/result" 2>&1 | tee "$BENCH_WORK/result-summary.txt"; exit ${PIPESTATUS[0]}
fi
# PACE=build|run (lab): the paced-message lab: one binary, quiet-time actions on or off, Node beside
if [ -n "${PACE:-}" ] && [ "$program" = rest ]; then
  o=$BENCH_WORK/out/cand
  io=; [ "$PACE" = build ] || io=1
  SCC_CLI=$(cli_of cand) INSTALL_ONLY=$io bash "$BENCH_DIR/harness/rest-build.sh" "$BACKEND" "$o" || exit 1
  v=$($BENCH_NODE -p "require('$BENCH_WORK/rest/node_modules/zapo-js/package.json').version")
  echo "ZAPO VERSION built: $v (wanted 1.14.0)"; [ "$v" = 1.14.0 ] || exit 1
  if [ "$PACE" = build ] && [ -n "${WT_BASE_DIR:-}" ]; then
    SCC_CLI=$(cli_of base) bash "$BENCH_DIR/harness/rest-build.sh" "$BACKEND" "$BENCH_WORK/out/base" || exit 1
    cp "$BENCH_WORK/out/base/zapo-rest-mysql-$BACKEND.bin" "$o/base.bin" || exit 1
  fi
  if [ "$PACE" = build ] && [ -n "${WT_LAB_DIR:-}" ]; then
    SCC_CLI=$WT_LAB_DIR/packages/cli/dist/main.js bash "$BENCH_DIR/harness/rest-build.sh" "$BACKEND" "$BENCH_WORK/out/lab" || exit 1
    cp "$BENCH_WORK/out/lab/zapo-rest-mysql-$BACKEND.bin" "$o/lab.bin" || exit 1
  fi
  [ "$PACE" = build ] && exit 0
  bin=$o/zapo-rest-mysql-$BACKEND.bin; chmod +x "$bin"
  if [ -f "$o/base.bin" ]; then chmod +x "$o/base.bin"; export BASE_BIN=$o/base.bin; fi
  if [ -f "$o/lab.bin" ]; then chmod +x "$o/lab.bin"; export LAB_BIN=$o/lab.bin; fi
  ( cd "$TREE" && REST_APPDIR=$BENCH_WORK/rest ZAPO_FAKE_SERVER=$TREE/packages/fake-server $BENCH_NODE --import tsx "$BENCH_DIR/harness/rest-pace.mts" "$bin" "$BENCH_WORK/result" ) 2>&1 | tee "$BENCH_WORK/result-summary.txt"; exit ${PIPESTATUS[0]}
fi
if [ -n "${PACE:-}" ]; then
  o=$BENCH_WORK/out/cand; store=${program#messaging-}
  bash "$BENCH_DIR/harness/mkbench.sh" "$store" messaging || exit 1
  $BENCH_NODE "$BENCH_DIR/harness/ladder-pace.mjs" "$TREE/packages/fake-server/bench-messaging-$store" || exit 1
  if [ "$PACE" = build ]; then
    SCC_CLI=$(cli_of cand) bash "$BENCH_DIR/harness/build.sh" "$store" "$BACKEND" "$o" plain || exit 1
    if [ -n "${WT_BASE_DIR:-}" ]; then
      SCC_CLI=$(cli_of base) bash "$BENCH_DIR/harness/build.sh" "$store" "$BACKEND" "$BENCH_WORK/out/base" plain || exit 1
      cp "$BENCH_WORK/out/base/messaging-$store-$BACKEND.bin" "$o/base.bin" || exit 1
    fi
    exit 0
  fi
  if [ -f "$o/base.bin" ]; then chmod +x "$o/base.bin"; export BASE_BIN=$o/base.bin; fi
  bin=$o/messaging-$store-$BACKEND.bin; chmod +x "$bin"
  $BENCH_NODE "$BENCH_DIR/harness/pace.mjs" "$program" "$bin" "$BENCH_WORK/result" 2>&1 | tee "$BENCH_WORK/result-summary.txt"; exit ${PIPESTATUS[0]}
fi
# DRAIN=1 (lab): the idle drain off | on in one binary, Node beside
if [ -n "${DRAIN:-}" ]; then
  o=$BENCH_WORK/out/cand; store=${program#messaging-}
  if [ "$DRAIN" = asan ]; then
    bash "$BENCH_DIR/harness/asan.sh" "$program" 2>&1 | tee "$BENCH_WORK/result-summary.txt"; rc=${PIPESTATUS[0]}
    cp "$BENCH_WORK"/result/*.err "$BENCH_WORK/result-summary.txt" "$ART/" 2>/dev/null
    exit $rc
  fi
  if [ "$program" = rest ]; then
    SCC_CLI=$(cli_of cand) bash "$BENCH_DIR/harness/rest-build.sh" "$BACKEND" "$o" || exit 1
    $BENCH_NODE "$BENCH_DIR/harness/drain-rest.mjs" "$o/zapo-rest-mysql-$BACKEND.bin" "$BENCH_WORK/result" 2>&1 | tee "$BENCH_WORK/result-summary.txt"
  else
    bash "$BENCH_DIR/harness/mkbench.sh" "$store" messaging
    $BENCH_NODE "$BENCH_DIR/harness/ladder-afteridle.mjs" "$TREE/packages/fake-server/bench-messaging-$store" || exit 1
    $BENCH_NODE "$BENCH_DIR/harness/ladder-drain.mjs" "$TREE/packages/fake-server/bench-messaging-$store" || exit 1
    if [ "${DRAIN_STAGE:-}" != run ]; then SCC_CLI=$(cli_of cand) bash "$BENCH_DIR/harness/build.sh" "$store" "$BACKEND" "$o" plain || exit 1; fi
    [ "${DRAIN_STAGE:-}" = build ] && exit 0
    bin=$o/messaging-$store-$BACKEND.bin; chmod +x "$bin"
    $BENCH_NODE "$BENCH_DIR/harness/drain.mjs" "$program" "$bin" "$BENCH_WORK/result" 2>&1 | tee "$BENCH_WORK/result-summary.txt"
  fi
  cp "$BENCH_WORK"/result/summary.md "$BENCH_WORK"/result/runs.json "$BENCH_WORK/result-summary.txt" "$ART/" 2>/dev/null
  cat "$BENCH_WORK/result/summary.md" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
  exit 0
fi
if [ "$program" = rest ]; then
  for side in "${sides[@]}"; do
    o=$BENCH_WORK/out/$side
    SCC_CLI=$(cli_of $side) bash "$BENCH_DIR/harness/rest-build.sh" "$BACKEND" "$o" || echo "REST build of $side failed"
    [ -f "$o/zapo-rest-mysql-$BACKEND.bin" ] && arms+=("$side:$o/zapo-rest-mysql-$BACKEND.bin")
    if [ "$LAYOUT" = order ] && [ -f "$o/zapo-rest-mysql-$BACKEND.bin" ]; then
      SCC_CLI=$(cli_of $side) EXTRA_ARGS="--layout-profile" bash "$BENCH_DIR/harness/rest-build.sh" "$BACKEND" "$o" -prof || { echo "instrumented build of $side failed"; continue; }
      mkdir -p "$ART/layout/$side"
      $BENCH_NODE "$BENCH_DIR/harness/rest-run.mjs" --out "$ART/layout/$side" --profile "$o/zapo-rest-mysql-$BACKEND-prof.bin" "$ART/layout/$side/profile.txt" || { echo "profile run of $side failed"; continue; }
      $BENCH_NODE "$(cli_of $side)" layout-order "$o/zapo-rest-mysql-$BACKEND-prof.bin" "$ART/layout/$side/profile.txt" -o "$ART/layout/$side/order.txt" || continue
      SCC_CLI=$(cli_of $side) EXTRA_ARGS="--layout-order $ART/layout/$side/order.txt" bash "$BENCH_DIR/harness/rest-build.sh" "$BACKEND" "$o" -ordered || { echo "ordered build of $side failed"; continue; }
      arms+=("$side-ordered:$o/zapo-rest-mysql-$BACKEND-ordered.bin")
    fi
  done
  [ ${#arms[@]} -gt 0 ] || { echo "no REST binary was built"; exit 1; }
  $BENCH_NODE "$BENCH_DIR/harness/rest-run.mjs" --out "$BENCH_WORK/result" --reps "$REPS" "${arms[@]}" | tee "$BENCH_WORK/result-summary.txt"
  summary "$BENCH_WORK/result"; report "$BENCH_WORK/result"; exit 0
fi
store=${program#messaging-}
bash "$BENCH_DIR/harness/mkbench.sh" "$store" messaging
for side in "${sides[@]}"; do
  o=$BENCH_WORK/out/$side
  for v in $VARIANTS; do
    SCC_CLI=$(cli_of $side) bash "$BENCH_DIR/harness/build.sh" "$store" "$BACKEND" "$o" "$v" || echo "build of $side/$v failed"
    suffix=""; [ "$v" = census ] && suffix="-census"
    f=$o/messaging-$store-$BACKEND$suffix.bin; [ -f "$f" ] && { chmod +x "$f"; arms+=("$side$suffix:$f"); }
  done
  plain=$o/messaging-$store-$BACKEND.bin
  if [ "$LAYOUT" = order ] && [ -f "$plain" ]; then
    SCC_CLI=$(cli_of $side) EXTRA_ARGS="--layout-profile" bash "$BENCH_DIR/harness/build.sh" "$store" "$BACKEND" "$o" plain -prof || { echo "instrumented build of $side failed"; continue; }
    mkdir -p "$ART/layout/$side"
    $BENCH_NODE "$BENCH_DIR/harness/profile-run.mjs" "$store" "$o/messaging-$store-$BACKEND-prof.bin" "$ART/layout/$side/profile.txt" "$ART/layout/$side" || { echo "profile run of $side failed"; continue; }
    $BENCH_NODE "$(cli_of $side)" layout-order "$o/messaging-$store-$BACKEND-prof.bin" "$ART/layout/$side/profile.txt" -o "$ART/layout/$side/order.txt" || continue
    SCC_CLI=$(cli_of $side) EXTRA_ARGS="--layout-order $ART/layout/$side/order.txt" bash "$BENCH_DIR/harness/build.sh" "$store" "$BACKEND" "$o" plain -ordered || { echo "ordered build of $side failed"; continue; }
    f=$o/messaging-$store-$BACKEND-ordered.bin; [ -f "$f" ] && { chmod +x "$f"; arms+=("$side-ordered:$f"); }
  fi
done
[ ${#arms[@]} -gt 0 ] || { echo "no binary was built"; exit 1; }
flags=(--store "$store" --out "$BENCH_WORK/result" --reps "$REPS" --smaps)
[ "${NODE_REF:-true}" = true ] && flags+=(--node)
[ "${IR:-0}" != 0 ] && flags+=(--ir "$IR")
[ "${MASSIF:-0}" != 0 ] && flags+=(--massif "$MASSIF")
[ "${PERF:-0}" = 1 ] && flags+=(--perf)
$BENCH_NODE "$BENCH_DIR/harness/run.mjs" "${flags[@]}" "${arms[@]}" | tee "$BENCH_WORK/result-summary.txt"
summary "$BENCH_WORK/result"
# the figures that otherwise live only in the artifact, echoed to the job log (REPORT_TOP = how many functions per arm, 0 = off)
report "$BENCH_WORK/result"
