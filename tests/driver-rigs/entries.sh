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
  pg-idle)          entry=pg-idle.ts;          extra=() ;;
  ioredis)          entry=redis-entry.ts;      extra=() ;;
  mongodb)          entry=mongo-entry.ts;      extra=() ;;
  mysql2-connect)   entry=mysql-connect.ts;    extra=(--npm-static mysql2) ;;
  pg-connect)       entry=pg-connect.ts;       extra=() ;;
  mysql2-roundtrip) entry=mysql-roundtrip.ts;  extra=(--npm-static mysql2) ;;
  pg-roundtrip)     entry=pg-roundtrip.ts;     extra=() ;;
  mysql2-pool)      entry=mysql-pool.ts;       extra=(--npm-static mysql2) ;;
  mysql2-pool-refused) entry=mysql-pool-refused.ts; extra=(--npm-static mysql2) ;;
  ioredis-roundtrip) entry=redis-roundtrip.ts; extra=() ;;
  mysql2-execunion) entry=mysql-execunion.ts;  extra=(--npm-static mysql2) ;;
  ws-roundtrip)     entry=ws/ws-roundtrip.ts; extra=(--npm-static ws) ;;
  ws-peer)          entry=ws/ws-peer.ts;      extra=(--npm-static ws) ;;
  # zapo through an http.Agent proxy, so that zapo takes its transport from ws; run against the fake server on Node.
  zapo-proxy)       entry=zapo-proxy/zapo-proxy.ts; extra=(--npm-static ws) ;;
  zapo-proxy114)    entry=zapo-proxy114/zapo-proxy.ts; extra=(--npm-static ws)
                    cp -f "$here/zapo-proxy/zapo-proxy.ts" "$here/zapo-proxy/tsconfig.json" "$here/zapo-proxy/zapo-userform.ts" "$here/zapo-proxy/zapo-userperf.ts" "$here/zapo-proxy114/" ;;
  # the complete user form: proxy auth and its 407, media up and down, link preview, a proxy cut and the reconnect.
  zapo-proxyuser)   entry=zapo-proxy/zapo-userform.ts; extra=(--npm-static ws) ;;
  zapo-proxy114user) entry=zapo-proxy114/zapo-userform.ts; extra=(--npm-static ws)
                    cp -f "$here/zapo-proxy/zapo-userform.ts" "$here/zapo-proxy/tsconfig.json" "$here/zapo-proxy/zapo-proxy.ts" "$here/zapo-proxy/zapo-userperf.ts" "$here/zapo-proxy114/" ;;
  # the measured twin of the user form: CPU and RSS beside Node per step, and what 20 reconnects leave behind.
  zapo-proxyperf)   entry=zapo-proxy/zapo-userperf.ts; extra=(--npm-static ws) ;;
  # what 200 reconnects keep, by owner: the same program built so that every object is its own malloc with its own stack.
  zapo-proxy114perf|zapo-proxy114cuts|zapo-proxy114cuts-llvm) entry=zapo-proxy114/zapo-userperf.ts; extra=(--npm-static ws)
                    [ "$driver" = zapo-proxy114cuts-llvm ] && backend=llvm
                    cp -f "$here/zapo-proxy/zapo-userperf.ts" "$here/zapo-proxy/zapo-userform.ts" "$here/zapo-proxy/zapo-proxy.ts" "$here/zapo-proxy/tsconfig.json" "$here/zapo-proxy114/" ;;
  # zapo dialing a host whose first address never answers (run-compare.sh sets the host up on the runner).
  zapo-proxy114hole) entry=zapo-proxy114/zapo-hole.ts; extra=(--npm-static ws)
                    cp -f "$here/zapo-proxy/zapo-hole.ts" "$here/zapo-proxy/tsconfig.json" "$here/zapo-proxy/zapo-userperf.ts" "$here/zapo-proxy/zapo-userform.ts" "$here/zapo-proxy/zapo-proxy.ts" "$here/zapo-proxy114/" ;;
  # time and system calls of a localhost connect, beside Node (run-compare.sh).
  localdial)        entry=localdial.cjs;       extra=() ;;
  # does 'connect' come before the socket is open (C only: a typed lookup is refused on LLVM).
  earlyconn)        entry=earlyconn.ts;        extra=() ;;
  # lookups that hang (run-compare.sh points the resolver at a black hole).
  slowdns)          entry=slowdns.ts;         extra=() ;;
  *) echo "unknown driver: $driver" >&2; exit 2 ;;
esac
[ "$base" = "$driver" ] || extra+=(--sanitize)
