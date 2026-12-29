#!/bin/bash
# reuse-base.sh <program> <out-dir> (LAB): take the old compiler's binary from the earlier paced run instead of building it again.
# The artifact's zip must have the sha256 the API reported for it. Any failure leaves <out-dir>/base.bin absent, and job.sh then builds it.
set -u
case "$1" in
  rest) id=18139043763; want=ca791ae2e51a228e2e0f4e5a6de25c1910dc1781cac7579cc003bdfadcb868ff ;;
  messaging-memory) id=18140776063; want=0ff6339e832ed133bf374f6cffa35e428ea81e151c9e3d41f72168faecf7f58f ;;
  messaging-sqlite) id=18140200382; want=e3ffca289461b0366895a27f84d76953717cdf4a098d6c0b640ae0e7b6949c3f ;;
  messaging-postgres) id=18141325590; want=c31cbfa438bb77bb12574f43820d5035c85b2dfd42ccb5fbb464c791d052e81e ;;
  messaging-redis) id=18139487617; want=fa08c8ac73326a0dde942984c99a02312e36cd64d23ac185068c58a1cec33258 ;;
  messaging-mysql) id=18141630861; want=d6b124edad4086129507b855f1a3aaedb801c87f3a08af0b6b0dce51d88545fe ;;
  *) echo "REUSE: no artifact for $1"; exit 0 ;;
esac
z=$(mktemp); d=$(mktemp -d)
gh api "repos/zapo-org/scriptc/actions/artifacts/$id/zip" > "$z" || { echo "REUSE: artifact $id could not be fetched, the old binary is built from source"; exit 0; }
got=$(sha256sum "$z" | cut -d' ' -f1)
[ "$got" = "$want" ] || { echo "REUSE: digest of artifact $id is $got, wanted $want: built from source"; exit 0; }
unzip -q "$z" -d "$d" && [ -f "$d/base.bin" ] || { echo "REUSE: no base.bin in artifact $id: built from source"; exit 0; }
mkdir -p "$2" && cp "$d/base.bin" "$2/base.bin" && echo "REUSE: base.bin from artifact $id, zip sha256 $got, binary sha256 $(sha256sum "$2/base.bin" | cut -d' ' -f1)"
