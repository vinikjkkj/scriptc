#!/bin/bash
# t2-build.sh <main|t|h> (LAB, agentreq): one LLVM REST binary of main, as it is or with zapo's session record codec swapped in the compiled input
set -eu
. "$(dirname "${BASH_SOURCE[0]}")/env.sh"
arm=$1; o=$BENCH_WORK/out/$arm; mkdir -p "$o" "$BENCH_WORK/art"
if [ "$arm" != main ]; then
  INSTALL_ONLY=1 SCC_CLI=unused bash "$BENCH_DIR/harness/rest-build.sh" llvm "$o"
  z="$HOME/.cache/scriptc/provenance/cdd1464f09f5ccd9944e501be2902a059efc8c76"
  if [ ! -d "$z" ]; then mkdir -p "$z" && curl -fsSL https://codeload.github.com/vinikjkkj/zapo/tar.gz/cdd1464f09f5ccd9944e501be2902a059efc8c76 | tar -xz -C "$z" --strip-components=1; fi
  python3 -I "$BENCH_DIR/harness/codec/arm.py" "$arm" "$TREE" "$HOME"/.cache/scriptc/provenance/*
fi
SCC_CLI=$WT_DIR/packages/cli/dist/main.js timeout 2700 bash "$BENCH_DIR/harness/rest-build.sh" llvm "$o" || { grep -a 'error' "$o"/*.log | head -30; exit 1; }
cp "$o/zapo-rest-mysql-llvm.bin" "$BENCH_WORK/art/$arm.bin"
if [ "$arm" != main ]; then grep -a -c 'LABCODEC' "$BENCH_WORK/art/$arm.bin"; fi
