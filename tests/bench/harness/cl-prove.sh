#!/bin/bash
# cl-prove.sh <c|llvm> <file> (LAB, agentreq): which backend made this binary, read from the file itself (source file names in its symbol table)
set -eu
want=$1; f=$2
files=$(readelf -sW "$f" | awk '$4=="FILE"{print $8}' | sort -u)
ll=$(grep -cE '\.ll$' <<< "$files" || true)
echo "PROVE $want $(sha256sum < "$f" | cut -c1-16) bytes=$(stat -c %s "$f") source-files=$(wc -l <<< "$files") ll=$ll: $(grep -E '\.ll$|^program|\.bin|main\.c$' <<< "$files" | tr '\n' ' ')"
echo "PROVE $want names: $(tr '\n' ' ' <<< "$files" | cut -c1-1500)"
echo "PROVE $want out-of-line: $(nm "$f" | grep -cE ' [tT] scr_(bytes_get_fast|bytes_set_fast)$' || true) scr_bytes_*_fast"
if [ "$want" = llvm ]; then [ "$ll" -gt 0 ] || { echo "PROVE FAIL: no .ll source in the llvm arm"; exit 1; }
else [ "$ll" -eq 0 ] || { echo "PROVE FAIL: .ll source in the c arm"; exit 1; }; fi
