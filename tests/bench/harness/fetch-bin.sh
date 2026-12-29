#!/bin/bash
# fetch-bin.sh <program> <out-dir> (LAB): the stored plain C binary of main b1d875652d (docs/builds.md) as <out-dir>/prog.bin. No build.
# The artifact zip must have the sha256 the API reports for it; anything else fails the job.
set -euo pipefail
case "$1" in
  messaging-redis) repo=zapo-org/scriptc; id=18173658172; want=6cb90e693e6dc799ec39b813ff926928f92d9648e1ca694740238491b12cf43b ;;
  messaging-postgres) repo=vinikjkkj/scriptc; id=18173849219; want=5e0163841974c0d79e309bf1742a5733a283b3d64e31fb5d078554da3f92e5e3 ;;
  messaging-sqlite) repo=zapo-org/scriptc; id=18175395876; want=05950346ffe37d33a6d9757533fab954e6c72c0296cc1ea5611a7339bbcfd031 ;;
  *) echo "no artifact for $1"; exit 1 ;;
esac
z=$(mktemp); d=$(mktemp -d)
gh api "repos/$repo/actions/artifacts/$id/zip" > "$z"
got=$(sha256sum "$z" | cut -d' ' -f1)
[ "$got" = "$want" ] || { echo "FETCH: digest of artifact $id is $got, wanted $want"; exit 1; }
unzip -q "$z" -d "$d"
mkdir -p "$2" && cp "$(find "$d" -name "$1-c.bin" | head -1)" "$2/prog.bin" && chmod +x "$2/prog.bin"
echo "FETCH: $1 of main b1d875652d from artifact $id of $repo, zip sha256 $got, binary sha256 $(sha256sum "$2/prog.bin" | cut -d' ' -f1)"
