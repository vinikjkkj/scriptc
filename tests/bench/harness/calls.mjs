// lab/cpucore: calls.mjs REPS STORE node|label:binary... (redis, postgres): server-side call counts of one recv_1to1 run per arm
// (setup included, identical in every arm, so equal totals mean equal calls per received message).
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
const ROOT = process.env.BENCH_DIR, NODE = process.env.BENCH_NODE || 'node', TREE = process.env.TREE
const req = createRequire(process.env.ZB_APP + '/package.json')
const [reps, store, ...arms] = process.argv.slice(2)
let client
if (store === 'redis') {
  const { Redis } = req('ioredis')
  client = new Redis({ host: process.env.ZAPO_TEST_REDIS_HOST ?? '127.0.0.1', port: Number(process.env.ZAPO_TEST_REDIS_PORT ?? 16379) })
} else {
  const pg = req('pg')
  client = new pg.Client({ host: process.env.ZAPO_TEST_PG_HOST ?? '127.0.0.1', port: Number(process.env.ZAPO_TEST_PG_PORT ?? 33418), user: 'postgres', password: process.env.ZAPO_TEST_PG_PASSWORD ?? 'x', database: 'postgres' })
  await client.connect()
}
for (let rep = 0; rep < Number(reps); rep++) {
  for (let i = 0; i < arms.length; i++) {
    const a = arms[(i + rep) % arms.length]
    const isNode = a === 'node', label = isNode ? 'node' : a.slice(0, a.indexOf(':'))
    if (spawnSync(NODE, [`${ROOT}/harness/resetdb.mjs`, store], { stdio: 'inherit' }).status !== 0) process.exit(3)
    if (store === 'redis') await client.config('RESETSTAT')
    const cmd = isNode ? [NODE, '--import', 'tsx', `packages/fake-server/bench-messaging-${store}/messaging.bench.ts`] : [a.slice(a.indexOf(':') + 1)]
    const run = spawnSync(cmd[0], cmd.slice(1), { cwd: TREE, env: { ...process.env, ZAPO_BENCH_STORE: store, ZAPO_BENCH_JSON: '1', ZAPO_BENCH_SCENARIOS: 'recv_1to1' }, stdio: ['ignore', 'ignore', 'inherit'], timeout: 900000 })
    await new Promise((r) => setTimeout(r, 2500))
    if (store === 'redis') {
      const stats = [...(await client.info('commandstats')).matchAll(/cmdstat_([^:]+):calls=(\d+)/g)].map((m) => [m[1], Number(m[2])]).filter(([k]) => !/^(info|config|flushall)/.test(k)).sort((x, y) => y[1] - x[1])
      console.log(`CALLS ${rep} ${label} exit=${run.status} total=${stats.reduce((t, x) => t + x[1], 0)} ${stats.map(([k, n]) => `${k}=${n}`).join(' ')}`)
    } else {
      const s = (await client.query("SELECT xact_commit, xact_rollback, tup_returned, tup_fetched, tup_inserted, tup_updated, tup_deleted FROM pg_stat_database WHERE datname='zapo_test'")).rows[0]
      console.log(`CALLS ${rep} ${label} exit=${run.status} ${Object.entries(s).map(([k, n]) => `${k}=${n}`).join(' ')}`)
    }
  }
}
if (store === 'redis') await client.quit(); else await client.end()
