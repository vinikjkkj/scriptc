# entries.sh <driver>: sets $entry (the rig file) and $extra (compiler flags) for a driver name. Sourced by build.sh and run-compare.sh.
# mysql2 is measured WITH --npm-static mysql2 (the defined mysql2 count); the connect and roundtrip entries use the same recipe.
# A "-llvm" suffix builds the same entry on the LLVM backend (every entry is proven on both).
# A "-asan" suffix (after "-llvm") builds with --sanitize: ASan and the runtime RC audit.
base=${driver%-asan}
backend=c
case "$base" in *-llvm) backend=llvm ;; esac
case "${base%-llvm}" in
  mysql2)           entry=mysql-entry.ts;      extra=(--npm-static mysql2) ;;
  pg)               entry=pg-entry.ts;         extra=() ;;
  ioredis)          entry=redis-entry.ts;      extra=() ;;
  mongodb)          entry=mongo-entry.ts;      extra=() ;;
  mysql2-connect)   entry=mysql-connect.ts;    extra=(--npm-static mysql2) ;;
  pg-connect)       entry=pg-connect.ts;       extra=() ;;
  mysql2-roundtrip) entry=mysql-roundtrip.ts;  extra=(--npm-static mysql2) ;;
  pg-roundtrip)     entry=pg-roundtrip.ts;     extra=() ;;
  mysql2-pool)      entry=mysql-pool.ts;       extra=(--npm-static mysql2) ;;
  mysql2-pool-refused) entry=mysql-pool-refused.ts; extra=(--npm-static mysql2) ;;
  ioredis-roundtrip) entry=redis-roundtrip.ts; extra=() ;;
  mysql2-tls)       entry=mysql-tls.ts;        extra=(--npm-static mysql2) ;;
  pg-tls)           entry=pg-tls.ts;           extra=() ;;
  ioredis-tls)      entry=redis-tls.ts;        extra=() ;;
  mysql2-execunion) entry=mysql-execunion.ts;  extra=(--npm-static mysql2) ;;
  ws-roundtrip)     entry=ws/ws-roundtrip.ts; extra=(--npm-static ws) ;;
  ws-peer)          entry=ws/ws-peer.ts;      extra=(--npm-static ws) ;;
  *) echo "unknown driver: $driver" >&2; exit 2 ;;
esac
[ "$base" = "$driver" ] || extra+=(--sanitize)
