#!/usr/bin/env bash
# Linux CI: runs "$@" and prints how low the machine's available memory went and whether the kernel killed a process for it.
low=$(mktemp)
( while :; do awk '/^MemAvailable:/ { print int($2 / 1024) }' /proc/meminfo; sleep 2; done ) >"$low" &
watch=$!
"$@"
status=$?
kill "$watch" 2>/dev/null
echo "mem: total=$(awk '/^MemTotal:/ { print int($2 / 1024) }' /proc/meminfo)MB min-available=$(sort -n "$low" | head -1)MB oom-kills=$(sudo -n dmesg 2>/dev/null | grep -c 'Out of memory' || true)"
rm -f "$low"
exit "$status"
