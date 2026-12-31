#!/bin/bash
# lab only: what the three tarballs hold, against 0.2.0 on npm.
set -uo pipefail
R=$RUNNER_TEMP; mkdir -p "$R/p020" "$R/out"
(cd "$R/p020" && npm pack --silent @scriptc-fork/runtime@0.2.0 @scriptc-fork/compiler@0.2.0 @scriptc-fork/scriptc@0.2.0 >/dev/null)
ls -l "$R/rc/tarballs" "$R/p020"
for pkg in runtime compiler scriptc; do
  new=$(ls "$R"/rc/tarballs/*fork-$pkg-0.3.0.tgz); old=$(ls "$R"/p020/*fork-$pkg-0.2.0.tgz)
  tar -tzf "$new" | sed 's|^package/||' | sort > "$R/out/$pkg-0.3.0.txt"
  tar -tzf "$old" | sed 's|^package/||' | sort > "$R/out/$pkg-0.2.0.txt"
  echo "PACK $pkg bytes $(stat -c %s "$old") -> $(stat -c %s "$new") unpacked $(gzip -dc "$old" | wc -c) -> $(gzip -dc "$new" | wc -c) files $(wc -l < "$R/out/$pkg-0.2.0.txt") -> $(wc -l < "$R/out/$pkg-0.3.0.txt")"
  echo "ADDED $pkg:"; comm -13 "$R/out/$pkg-0.2.0.txt" "$R/out/$pkg-0.3.0.txt" | head -200
  echo "REMOVED $pkg:"; comm -23 "$R/out/$pkg-0.2.0.txt" "$R/out/$pkg-0.3.0.txt" | head -50
  echo "SUSPECT $pkg: $(grep -ciE '(^|/)(lab|research|\.cache|node_modules|test|tests)/|\.(o|a|obj|lib|profraw|profdata|cpuprofile|heapsnapshot|log|env)$' "$R/out/$pkg-0.3.0.txt")"
  grep -iE '(^|/)(lab|research|\.cache|node_modules|test|tests)/|\.(o|a|obj|lib|profraw|profdata|cpuprofile|heapsnapshot|log|env)$' "$R/out/$pkg-0.3.0.txt" | head -30
done
for f in src/scr_callreuse.c src/scr_bytecopy.c tools/scr_record.c; do echo "MUST runtime $f $(grep -cx "$f" "$R/out/runtime-0.3.0.txt")"; done
for f in dist/backend/layout-order.js dist/backend/recorder.js dist/ir/turn-copy.js surface-manifest.json; do echo "MUST compiler $f $(grep -cx "$f" "$R/out/compiler-0.3.0.txt")"; done
for f in dist/pgo.js dist/pgo-config.js; do echo "MUST scriptc $f $(grep -cx "$f" "$R/out/scriptc-0.3.0.txt")"; done
