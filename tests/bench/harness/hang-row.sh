#!/bin/bash
# LAB (ram10): one corpus row many times. Env: WT_DIR, WT_BASE_DIR, BENCH_NODE, BENCH_WORK, HANG (repetitions per arm), HANG_BE (c|llvm), HANG_ROW.
# Arms, interleaved: cand, base, off (cand with SCR_IDLE_COLLECT=0: every quiet collection off, main's too); node every tenth turn.
# The second half of the repetitions runs beside one busy loop per CPU. A run still alive at 60 s is a HANG: its state is printed, then it is killed.
set -u
row=${HANG_ROW:-27998-body-reader-woken-by-another-socket.ts}; be=${HANG_BE:-llvm}; n=${HANG:-100}; o=$BENCH_WORK/hang; mkdir -p "$o"
for side in cand base; do
  t=$WT_DIR; [ $side = base ] && t=$WT_BASE_DIR
  ( cd "$WT_DIR" && $BENCH_NODE "$t/packages/cli/dist/main.js" build "tests/corpus/$row" --backend "$be" -o "$o/$side" ) > "$o/$side.build.log" 2>&1
  echo "HANGBUILD $side rc=$? $(git -C "$t" rev-parse HEAD 2>/dev/null) $(sha256sum "$o/$side" | cut -c1-16)"
  [ -x "$o/$side" ] || { tail -20 "$o/$side.build.log"; exit 1; }
done
cp "$o/cand" "$o/off"
( cd "$WT_DIR" && $BENCH_NODE --import tsx "tests/corpus/$row" ) > "$o/want.out" 2>"$o/want.err"; echo "HANGNODE rc=$? lines=$(wc -l < "$o/want.out") wrong_words=$(grep -c WRONG "$o/want.out")"
state() { # <pid> <arm> <turn>
  local p=$1
  echo "HANGSTATE arm=$2 turn=$3 pid=$p uptime_s=$(cut -d' ' -f1 /proc/uptime)"
  sudo cat /proc/$p/status | grep -E '^(State|Threads|VmRSS)'
  for k in /proc/$p/task/*; do echo "-- task ${k##*/} wchan=$(sudo cat $k/wchan) cpu=$(awk '{print $14+$15}' $k/stat)"; sudo cat $k/stack 2>/dev/null; done
  echo "-- fds"; sudo ls -l /proc/$p/fd | awk '{print $9, $10, $11}'
  for f in $(sudo ls /proc/$p/fd); do i=$(sudo cat /proc/$p/fdinfo/$f 2>/dev/null); case $i in *tfd:*) echo "-- epoll fd $f"; echo "$i" | grep tfd;; esac; done
  echo "-- sockets"; sudo ss -tanp | grep "pid=$p," 
  if command -v gdb >/dev/null; then
    sudo gdb -batch -nx -p $p -ex 'thread apply all bt' \
      -ex 'echo -- ntimers\n' -ex 'x/1gd &scr_ntimers' -ex 'echo -- timer0\n' -ex 'x/4gx *(long*)&scr_timers' -ex 'echo -- timer0 deadline\n' -ex 'x/1fg *(long*)&scr_timers' \
      -ex 'echo -- ready_len\n' -ex 'x/1gd &scr_ready_len' -ex 'echo -- immediates\n' -ex 'x/1dw &scr_pending_immediates' \
      -ex 'echo -- trim_tail trim_next quiet_since\n' -ex 'x/1fg &scr_heap_trim_tail_ms' -ex 'x/1fg &scr_heap_trim_next_ms' -ex 'x/1fg &scr_quiet_since_ms' \
      -ex 'echo -- roots live quiet_live\n' -ex 'x/1gd &scr_nroots' -ex 'x/1gd &scr_cyc_live' -ex 'x/1gd &scr_cyc_quiet_live' 2>&1 | head -200
  else echo "no gdb"; fi
  command -v strace >/dev/null && sudo timeout 3 strace -f -tt -p $p -e trace=epoll_wait,epoll_pwait,poll,ppoll,nanosleep,clock_nanosleep,read,write,futex 2>&1 | head -40
  echo "HANGSTATE END"
}
declare -A runs hangs bad secs max passes
load=()
one() { # <arm> <turn>
  local a=$1 i=$2 p s0 ms rc env=()
  [ $a = off ] && env=(SCR_IDLE_COLLECT=0)
  s0=$(date +%s%N)
  ( cd "$WT_DIR" && exec env SCR_IDLE_COLLECT_STAT=1 "${env[@]}" "$o/$a" ) > "$o/run.out" 2> "$o/run.err" & p=$!
  while kill -0 $p 2>/dev/null && [ $(( ($(date +%s%N) - s0) / 1000000 )) -lt 60000 ]; do sleep 0.2; done
  if kill -0 $p 2>/dev/null; then
    hangs[$a]=$(( ${hangs[$a]:-0} + 1 ))
    echo "HANG arm=$a be=$be turn=$i loaded=${#load[@]}"
    [ ${hangs[$a]} -le 3 ] && { state $p $a $i; echo "-- stdout so far"; cat "$o/run.out"; echo "-- stderr tail"; tail -20 "$o/run.err"; }
    kill -9 $p 2>/dev/null; wait $p 2>/dev/null
  else
    wait $p; rc=$?
    if [ $rc != 0 ] || ! cmp -s "$o/run.out" "$o/want.out"; then bad[$a]=$(( ${bad[$a]:-0} + 1 )); echo "HANGBAD arm=$a turn=$i rc=$rc"; diff "$o/want.out" "$o/run.out" | head -8; grep -v idlecollect "$o/run.err" | tail -5; fi
    ms=$(( ($(date +%s%N) - s0) / 1000000 )); secs[$a]=$(( ${secs[$a]:-0} + ms )); [ $ms -gt ${max[$a]:-0} ] && max[$a]=$ms
  fi
  runs[$a]=$(( ${runs[$a]:-0} + 1 ))
  passes[$a]=$(( ${passes[$a]:-0} + $(grep -c 'why=weight' "$o/run.err") ))
}
tally() { for a in cand base off; do ok=$(( ${runs[$a]:-0} - ${hangs[$a]:-0} )); echo "HANGTALLY be=$be at=$1 arm=$a runs=${runs[$a]:-0} hangs=${hangs[$a]:-0} bad=${bad[$a]:-0} mean_ms=$(( ${secs[$a]:-0} / (ok > 0 ? ok : 1) )) max_ms=${max[$a]:-0} weight_passes=${passes[$a]:-0}"; done; }
for i in $(seq 1 $n); do
  if [ $i = $(( n / 2 + 1 )) ]; then tally unloaded-half; for c in $(seq 1 $(nproc)); do bash -c 'while :; do :; done' & load+=($!); done; echo "HANGLOAD on, $(nproc) busy loops"; fi
  for a in cand base off; do one $a $i; done
  [ $(( i % 10 )) = 0 ] && { echo "progress $i load=$(cut -d' ' -f1-3 /proc/loadavg)"; tally $i; }
done
[ ${#load[@]} -gt 0 ] && kill "${load[@]}" 2>/dev/null
tally end
