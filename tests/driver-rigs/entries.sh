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
  mysql2-execunion) entry=mysql-execunion.ts;  extra=(--npm-static mysql2) ;;
  ws-roundtrip)     entry=ws/ws-roundtrip.ts; extra=(--npm-static ws) ;;
  ws-peer)          entry=ws/ws-peer.ts;      extra=(--npm-static ws) ;;
  # every kind of message against the fake server, the events and the Postgres rows, beside Node.
  zapo-wire)        entry=zapo-wire/zapo-wire.ts; extra=() ;;
  zapo-wire-llvm)   entry=zapo-wire/zapo-wire.ts; extra=(); backend=llvm ;;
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
  zapo-proxy114perf|zapo-proxy114cuts) entry=zapo-proxy114/zapo-userperf.ts; extra=(--npm-static ws)
                    cp -f "$here/zapo-proxy/zapo-userperf.ts" "$here/zapo-proxy/zapo-userform.ts" "$here/zapo-proxy/zapo-proxy.ts" "$here/zapo-proxy/tsconfig.json" "$here/zapo-proxy114/" ;;
  zapo-proxy114leak) entry=zapo-proxy114/zapo-shared.ts; extra=(--npm-static ws)
                    cp -f "$here/zapo-proxy/zapo-shared.ts" "$here/zapo-proxy/tsconfig.json" "$here/zapo-proxy/zapo-proxy.ts" "$here/zapo-proxy/zapo-userform.ts" "$here/zapo-proxy/zapo-userperf.ts" "$here/zapo-proxy114/" ;;
  zapo-proxy114shared|zapo-proxy114long|zapo-proxy114held|zapo-proxy114heldnp) entry=zapo-proxy114/zapo-shared.ts; extra=(--npm-static ws)
                    cp -f "$here/zapo-proxy/zapo-shared.ts" "$here/zapo-proxy/tsconfig.json" "$here/zapo-proxy/zapo-proxy.ts" "$here/zapo-proxy/zapo-userform.ts" "$here/zapo-proxy/zapo-userperf.ts" "$here/zapo-proxy114/" ;;
  zapo-proxy114longmy|zapo-proxy114longmy-llvm) entry=zapo-proxy114/zapo-longmy.ts; extra=(--npm-static ws --npm-static mysql2)
                    cp -f "$here/zapo-proxy/zapo-longmy.ts" "$here/zapo-proxy/zapo-shared.ts" "$here/zapo-proxy/tsconfig.json" "$here/zapo-proxy/zapo-proxy.ts" "$here/zapo-proxy/zapo-userform.ts" "$here/zapo-proxy/zapo-userperf.ts" "$here/zapo-proxy114/" ;;
  # http-, https- and socks-proxy-agent, one probe per package and major, ws and media each, beside Node.
  agents)           entry=proxy-agents;        extra=() ;;
  # corpus rows (rows.txt) on Node, C and LLVM, and the order-parity baselines still missing.
  rows|hang)             entry=rows.txt;            extra=() ;;
  *) echo "unknown driver: $driver" >&2; exit 2 ;;
esac
[ "$base" = "$driver" ] || extra+=(--sanitize)
