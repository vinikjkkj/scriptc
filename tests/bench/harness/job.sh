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
order_counts() { # how many program functions (sc_*) and runtime ones each order file of a side lists
  for _f in "$1"/order*.txt; do [ -f "$_f" ] && echo "ORDERCOUNT ${_f#$ART/layout/}: sc_ $(grep -c '^sc_' "$_f") scr_ $(grep -c '^scr_' "$_f") all $(grep -vc '^#' "$_f")" | tee -a "$ART/ordercounts.txt"; done
}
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
labecho() { for _f in "$ART"/*.txt; do [ -f "$_f" ] || continue; echo "=== LABECHO $(basename "$_f") ($(wc -c < "$_f") bytes, first 30000 shown)"; head -c 30000 "$_f"; echo; echo "=== END LABECHO"; done; }
arms=()
# lab/cpucore: ENVARMS="name:backend:VAR=value|..." = one arm per item, the candidate compiler built with that one variable set ("name:backend:" = none)
envarms() { # <rest|store>
  local item name be kv o f
  IFS='|' read -ra _items <<< "$ENVARMS"
  for item in "${_items[@]}"; do
    name=${item%%:*}; be=${item#*:}; be=${be%%:*}; kv=${item#*:*:}; o=$BENCH_WORK/out/cand-$name
    ( [ -n "$kv" ] && export "$kv"
      if [ "$1" = rest ]; then SCC_CLI=$(cli_of cand) bash "$BENCH_DIR/harness/rest-build.sh" "$be" "$o"; else SCC_CLI=$(cli_of cand) bash "$BENCH_DIR/harness/build.sh" "$1" "$be" "$o" plain; fi ) || echo "build of arm $name failed"
    if [ "$1" = rest ]; then f=$o/zapo-rest-mysql-$be.bin; else f=$o/messaging-$1-$be.bin; fi
    [ -f "$f" ] && { chmod +x "$f"; arms+=("cand-$name:$f"); echo "LABARM $name text=$(readelf -SW "$f" | awk '{sub(/^.*\] */,"")} $1==".text"{print strtonum("0x"$5)}') file=$(stat -c %s "$f")"; }
    grep -h "SCR_LAB_RULE" "$o"/*.log | head -2
  done
}
labsmaps() { # resident code and data of the binary at peak, per arm
  for _j in "$BENCH_WORK"/result/*.smaps.json "$BENCH_WORK"/result/*.smaps/smaps.json; do [ -f "$_j" ] || continue
    python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); c=d.get("classes",{}); print("LABSMAPS", sys.argv[1].split("result/")[1], "peak", d.get("peak_vmrss_kb"), " ".join("%s=%d"%(k.split(":")[-1],v["Rss"]) for k,v in c.items() if k.startswith("main-binary")))' "$_j"; done
}
if [ "$program" = rest ]; then
  if [ -n "${ENVARMS:-}" ]; then
    envarms rest
    [ ${#arms[@]} -gt 0 ] || { echo "no REST binary was built"; exit 1; }
    $BENCH_NODE "$BENCH_DIR/harness/rest-run.mjs" --out "$BENCH_WORK/result" --reps "$REPS" --smaps "${arms[@]}" | tee "$BENCH_WORK/result-summary.txt"
    labsmaps; summary "$BENCH_WORK/result"; report "$BENCH_WORK/result"; exit 0
  fi
  if [ -n "${BACKENDS:-}" ]; then
    for side in "${sides[@]}"; do
      for be in $BACKENDS; do
        o=$BENCH_WORK/out/$side-$be
        SCC_CLI=$(cli_of $side) bash "$BENCH_DIR/harness/rest-build.sh" "$be" "$o" || echo "REST build of $side/$be failed"
        [ -f "$o/zapo-rest-mysql-$be.bin" ] && arms+=("$side-$be:$o/zapo-rest-mysql-$be.bin")
      done
    done
    [ ${#arms[@]} -gt 0 ] || { echo "no REST binary was built"; exit 1; }
    $BENCH_NODE "$BENCH_DIR/harness/rest-run.mjs" --out "$BENCH_WORK/result" --reps "$REPS" --smaps "${arms[@]}" | tee "$BENCH_WORK/result-summary.txt"
    summary "$BENCH_WORK/result"; report "$BENCH_WORK/result"; exit 0
  fi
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
      # lab/cpucore: PGO_WINDOWS=1 adds an arm ordered from the SAME profile with the signal's epochs ignored (window-count tiers)
      if [ "${PGO_WINDOWS:-0}" = 1 ]; then
        sed '1s/ epochs=[0-9]*/ epochs=1/' "$ART/layout/$side/profile.txt" > "$ART/layout/$side/profile-win.txt"
        $BENCH_NODE "$(cli_of $side)" layout-order "$o/zapo-rest-mysql-$BACKEND-prof.bin" "$ART/layout/$side/profile-win.txt" -o "$ART/layout/$side/order-win.txt" &&
          SCC_CLI=$(cli_of $side) EXTRA_ARGS="--layout-order $ART/layout/$side/order-win.txt" bash "$BENCH_DIR/harness/rest-build.sh" "$BACKEND" "$o" -windows &&
          arms+=("$side-windows:$o/zapo-rest-mysql-$BACKEND-windows.bin")
      fi
      # lab/cpucore: PGO_CLI=1 adds the arm a user gets from the one command (--pgo-run, no signal), beside the harness's --layout-profile arms
      if [ "${PGO_CLI:-0}" = 1 ]; then
        printf '#!/bin/sh\nRR_NOSIG=1 exec %q %q --out %q --profile "$SCR_PGO_BIN" "$SCR_LAYOUT_PROFILE_OUT"\n' "$BENCH_NODE" "$BENCH_DIR/harness/rest-run.mjs" "$ART/layout/$side/cli" > "$ART/layout/$side/pgo-cmd.sh"; chmod +x "$ART/layout/$side/pgo-cmd.sh"
        SCC_CLI=$(cli_of $side) EXTRA_ARGS="--pgo-run $ART/layout/$side/pgo-cmd.sh --pgo-timeout 900 --layout-order-out $ART/layout/$side/order-cli.txt" bash "$BENCH_DIR/harness/rest-build.sh" "$BACKEND" "$o" -cli &&
          arms+=("$side-cli:$o/zapo-rest-mysql-$BACKEND-cli.bin")
        order_counts "$ART/layout/$side"
      fi
    fi
  done
  [ ${#arms[@]} -gt 0 ] || { echo "no REST binary was built"; exit 1; }
  # RESTREACH: the compiler's own diagnostics of each REST build (warnings, SC codes, fences, refusals) go to the log through LABECHO
  for side in "${sides[@]}"; do
    _bl=$BENCH_WORK/out/$side/zapo-rest-mysql-$BACKEND.build.log
    [ -f "$_bl" ] && bash "$BENCH_DIR/harness/diag.sh" "$_bl" > "$ART/diag-$side.txt"
  done
  _rf=(--smaps); [ "${IR:-0}" != 0 ] && { _rf+=(--ir); export RR_SLOW=${RR_SLOW:-60}; }
  $BENCH_NODE "$BENCH_DIR/harness/rest-run.mjs" --out "$BENCH_WORK/result" --reps "$REPS" "${_rf[@]}" "${arms[@]}" | tee "$BENCH_WORK/result-summary.txt"
  [ "${IR:-0}" != 0 ] && $BENCH_NODE "$BENCH_DIR/harness/reach.mjs" "$BENCH_WORK/result" "$ART" || true
  summary "$BENCH_WORK/result"; report "$BENCH_WORK/result"; labecho; exit 0
fi
store=${program#messaging-}
bash "$BENCH_DIR/harness/mkbench.sh" "$store" messaging
if [ -n "${BACKENDS:-}" ]; then # both backends as arms of one run: plain binaries only
  for side in "${sides[@]}"; do
    for be in $BACKENDS; do
      o=$BENCH_WORK/out/$side-$be
      SCC_CLI=$(cli_of $side) bash "$BENCH_DIR/harness/build.sh" "$store" "$be" "$o" plain || echo "build of $side/$be failed"
      f=$o/messaging-$store-$be.bin; [ -f "$f" ] && { chmod +x "$f"; arms+=("$side-$be:$f"); }
    done
  done
  VARIANTS=
fi
if [ -n "${ENVARMS:-}" ]; then envarms "$store"; VARIANTS=; fi
for side in "${sides[@]}"; do
  [ -z "$VARIANTS" ] && break
  o=$BENCH_WORK/out/$side
  for v in $VARIANTS; do
    SCC_CLI=$(cli_of $side) bash "$BENCH_DIR/harness/build.sh" "$store" "$BACKEND" "$o" "$v" || echo "build of $side/$v failed"
    suffix=""; [ "$v" = census ] && suffix="-census"
    f=$o/messaging-$store-$BACKEND$suffix.bin; [ -f "$f" ] && { chmod +x "$f"; arms+=("$side$suffix:$f"); }
  done
  plain=$o/messaging-$store-$BACKEND.bin
  # lab/cpucore: CYCOFF=1 adds one arm per side: the SAME binary with every collector pass switched off by its two runtime knobs
  if [ "${CYCOFF:-0}" = 1 ] && [ -f "$plain" ]; then
    printf '#!/bin/sh\nSCR_CYCLE_IDLE_PACE=1 SCR_CYCLE_THRESHOLD=1000000000 exec %q "$@"\n' "$plain" > "$plain.off"; chmod +x "$plain.off"; arms+=("$side-off:$plain.off")
    # CYCSPLIT=1: one arm with only the between-turns (idle) pass off, one with only the release-triggered passes off
    if [ "${CYCSPLIT:-0}" = 1 ]; then
      printf '#!/bin/sh\nSCR_CYCLE_IDLE_PACE=1 exec %q "$@"\n' "$plain" > "$plain.noidle"; chmod +x "$plain.noidle"; arms+=("$side-noidle:$plain.noidle")
      printf '#!/bin/sh\nSCR_CYCLE_THRESHOLD=1000000000 exec %q "$@"\n' "$plain" > "$plain.norel"; chmod +x "$plain.norel"; arms+=("$side-norel:$plain.norel")
    fi
  fi
  if [ "$LAYOUT" = order ] && [ -f "$plain" ]; then
    SCC_CLI=$(cli_of $side) EXTRA_ARGS="--layout-profile" bash "$BENCH_DIR/harness/build.sh" "$store" "$BACKEND" "$o" plain -prof || { echo "instrumented build of $side failed"; continue; }
    mkdir -p "$ART/layout/$side"
    $BENCH_NODE "$BENCH_DIR/harness/profile-run.mjs" "$store" "$o/messaging-$store-$BACKEND-prof.bin" "$ART/layout/$side/profile.txt" "$ART/layout/$side" || { echo "profile run of $side failed"; continue; }
    $BENCH_NODE "$(cli_of $side)" layout-order "$o/messaging-$store-$BACKEND-prof.bin" "$ART/layout/$side/profile.txt" -o "$ART/layout/$side/order.txt" || continue
    SCC_CLI=$(cli_of $side) EXTRA_ARGS="--layout-order $ART/layout/$side/order.txt" bash "$BENCH_DIR/harness/build.sh" "$store" "$BACKEND" "$o" plain -ordered || { echo "ordered build of $side failed"; continue; }
    f=$o/messaging-$store-$BACKEND-ordered.bin; [ -f "$f" ] && { chmod +x "$f"; arms+=("$side-ordered:$f"); }
    if [ "${PGO_WINDOWS:-0}" = 1 ]; then
      sed '1s/ epochs=[0-9]*/ epochs=1/' "$ART/layout/$side/profile.txt" > "$ART/layout/$side/profile-win.txt"
      $BENCH_NODE "$(cli_of $side)" layout-order "$o/messaging-$store-$BACKEND-prof.bin" "$ART/layout/$side/profile-win.txt" -o "$ART/layout/$side/order-win.txt" &&
        SCC_CLI=$(cli_of $side) EXTRA_ARGS="--layout-order $ART/layout/$side/order-win.txt" bash "$BENCH_DIR/harness/build.sh" "$store" "$BACKEND" "$o" plain -windows
      f=$o/messaging-$store-$BACKEND-windows.bin; [ -f "$f" ] && { chmod +x "$f"; arms+=("$side-windows:$f"); }
    fi
    if [ "${PGO_CLI:-0}" = 1 ]; then
      printf '#!/bin/sh\ncd %q && %q %q %q && ZAPO_BENCH_STORE=%q ZAPO_BENCH_JSON=1 exec "$SCR_PGO_BIN"\n' "$TREE" "$BENCH_NODE" "$BENCH_DIR/harness/resetdb.mjs" "$store" "$store" > "$ART/layout/$side/pgo-cmd.sh"; chmod +x "$ART/layout/$side/pgo-cmd.sh"
      SCC_CLI=$(cli_of $side) EXTRA_ARGS="--pgo-run $ART/layout/$side/pgo-cmd.sh --pgo-timeout 900 --layout-order-out $ART/layout/$side/order-cli.txt" bash "$BENCH_DIR/harness/build.sh" "$store" "$BACKEND" "$o" plain -cli
      f=$o/messaging-$store-$BACKEND-cli.bin; [ -f "$f" ] && { chmod +x "$f"; arms+=("$side-cli:$f"); }
      order_counts "$ART/layout/$side"
    fi
  fi
done
[ ${#arms[@]} -gt 0 ] || { echo "no binary was built"; exit 1; }
flags=(--store "$store" --out "$BENCH_WORK/result" --reps "$REPS" --smaps)
[ "${NODE_REF:-true}" = true ] && flags+=(--node)
[ "${IR:-0}" != 0 ] && flags+=(--ir "$IR")
[ "${MASSIF:-0}" != 0 ] && flags+=(--massif "$MASSIF")
[ "${PERF:-0}" = 1 ] && flags+=(--perf)
[ "${THREADS:-0}" = 1 ] && export PMON_THREADS=1   # pmon samples every thread of the lane and of its child (report.mjs prints them)
$BENCH_NODE "$BENCH_DIR/harness/run.mjs" "${flags[@]}" "${arms[@]}" | tee "$BENCH_WORK/result-summary.txt"
labsmaps
summary "$BENCH_WORK/result"
# the figures that otherwise live only in the artifact, echoed to the job log (REPORT_TOP = how many functions per arm, 0 = off)
report "$BENCH_WORK/result"
# lab counters (extra_env pointing @OUT@/x.txt at a file) reach the log too: every *.txt under artifacts/, capped, between LABECHO markers
labecho
