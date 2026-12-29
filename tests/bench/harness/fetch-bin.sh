#!/bin/bash
# fetch-bin.sh <program> <out-dir> (LAB): the plain binary of main d7e88ceebf that an earlier paced run built (docs: builds.md). No build here.
# The artifact zip must have the sha256 the API reports for it; anything else fails the job.
set -euo pipefail
case "$1" in
  rest) id=18143223234; want=fb0282eaf3b736860a006ef3386d4c79657e602f958ea500e1a558b9a3b2a1bc; f=zapo-rest-mysql-c.bin ;;
  messaging-memory) id=18144581296; want=2236d6140070519229bc703c43fdd0de7a1340b2c3261b74c5d4ebc41473a36b; f=messaging-memory-c.bin ;;
  messaging-sqlite) id=18144726707; want=35b90fbe7f85b576ffcd5b5da817ba8d9210b2faec6576306beb1e6b76d90c57; f=messaging-sqlite-c.bin ;;
  messaging-postgres) id=18144921417; want=bda3e4f4aafe9498dcd3b87f190dfce61b98e5b62dbd6f7f6dec91ee46e9b6d9; f=messaging-postgres-c.bin ;;
  messaging-redis) id=18144985543; want=35f37e8fd3df565b8ce22adc4d5004317cf0bd74ffdd64f9d8ef639bc3caa70f; f=messaging-redis-c.bin ;;
  messaging-mysql) id=18144414386; want=3dd87235ebbe20b39ba1b9dccf9d3f5e34c5a15d230e452f1e4d1825a0c30eed; f=messaging-mysql-c.bin ;;
  *) echo "no artifact for $1"; exit 1 ;;
esac
z=$(mktemp); d=$(mktemp -d)
gh api "repos/zivyn/scriptc/actions/artifacts/$id/zip" > "$z"
got=$(sha256sum "$z" | cut -d' ' -f1)
[ "$got" = "$want" ] || { echo "FETCH: digest of artifact $id is $got, wanted $want"; exit 1; }
unzip -q "$z" -d "$d"
mkdir -p "$2" && cp "$d/$f" "$2/$f"
echo "FETCH: $f of main d7e88ceebf from artifact $id, zip sha256 $got, binary sha256 $(sha256sum "$2/$f" | cut -d' ' -f1)"
