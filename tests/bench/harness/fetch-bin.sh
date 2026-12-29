#!/bin/bash
# fetch-bin.sh <program> <out-dir> (LAB): the plain binary of main b1d875652d that an earlier run built (docs: builds.md, run 52596504755). No build here.
# The artifact zip must have the sha256 the API reports for it; anything else fails the job.
set -euo pipefail
case "$1" in
  rest) repo=vinikjkkj/scriptc; id=18178261469; want=925bd8061a3d37463b5eabba860bf69eb5bd8e6125eee8a40e4cab8e2474d9ff; f=prog.bin; out=zapo-rest-mysql-c.bin ;;
  messaging-memory) repo=vinikjkkj/scriptc; id=18177727426; want=bf051cf8d8b8dbef5f64433d8d945b9e15f36e2b489fd82f451fc0f9b6d3e4d5; f=prog.bin; out=messaging-memory-c.bin ;;
  messaging-mysql) repo=zivyn/scriptc; id=18174781896; want=882501e11848c997407a0d96f5955a13feeb505df8d6eaa57cccb8d313cefc81; f=messaging-mysql-c.bin; out=$f ;;
  messaging-postgres) repo=vinikjkkj/scriptc; id=18173849219; want=5e0163841974c0d79e309bf1742a5733a283b3d64e31fb5d078554da3f92e5e3; f=messaging-postgres-c.bin; out=$f ;;
  *) echo "no artifact for $1"; exit 1 ;;
esac
z=$(mktemp); d=$(mktemp -d)
gh api "repos/$repo/actions/artifacts/$id/zip" > "$z"
got=$(sha256sum "$z" | cut -d' ' -f1)
[ "$got" = "$want" ] || { echo "FETCH: digest of artifact $id is $got, wanted $want"; exit 1; }
unzip -q "$z" -d "$d"
mkdir -p "$2" && cp "$(find "$d" -name "$f" | head -1)" "$2/$out" && chmod +x "$2/$out"
echo "FETCH: $out of main b1d875652d from artifact $id of $repo, zip sha256 $got, binary sha256 $(sha256sum "$2/$out" | cut -d' ' -f1)"
