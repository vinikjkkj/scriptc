#!/usr/bin/env bash
# hang-one.sh <binary> <dir> <n>: one run under a 20 s limit. The first run still alive after it is dumped: every thread's
# stack, the open handles, the epoll set and its sockets.
bin=$1 d=$2 i=$3
"$bin" > "$d/$i.out" 2>&1 &
p=$!
for t in $(seq 200); do kill -0 $p 2>/dev/null || break; sleep 0.1; done
if kill -0 $p 2>/dev/null; then
  if mkdir "$d/dumped" 2>/dev/null; then
    {
      echo "== HANG run $i; stdout and stderr so far:"; cat "$d/$i.out"
      echo "== threads"; sudo gdb -p $p -batch -ex 'set pagination off' -ex 'thread apply all bt' 2>&1 | grep -E '^(Thread|#)' | cut -c1-200 | head -60
      echo "== fds"; ls -l /proc/$p/fd | awk '{print $9, $10, $11}'
      echo "== sockets"; ss -tanpe | grep "pid=$p," | cut -c1-200
      echo "== who listens on the ports this program is connected to (all processes)"
      for q in $(ss -tanp | grep "pid=$p," | awk '$1 == "ESTAB" { n = split($5, a, ":"); print a[n] }'); do
        echo "peer port $q:"; sudo ss -tlnp "( sport = :$q )" | tail -n +2 | cut -c1-200
      done
      echo "== epoll"; for f in /proc/$p/fdinfo/*; do grep -H '^tfd' "$f" 2>/dev/null; done
    } > "$d/dump.txt"
  fi
  kill -9 $p 2>/dev/null; wait $p 2>/dev/null
  echo HANG
else
  wait $p; code=$?
  if [ $code = 0 ] && cmp -s "$d/node.out" "$d/$i.out"; then echo OK
  else
    mkdir "$d/badshown" 2>/dev/null && { echo "== BAD run $i exit $code"; diff "$d/node.out" "$d/$i.out" | head -30; } > "$d/bad.txt"
    echo "BAD$code"
  fi
fi
rm -f "$d/$i.out"
