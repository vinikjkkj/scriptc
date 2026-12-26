// lab/dynmysql: counts.mjs REPS STORE node|label:binary... Server-side counters per bench phase (mysql only): statements, rows the server sent,
// rows read, bytes. A snapshot at every [phase-begin] and [phase-end]; the difference is the phase. PH lines per rep, DG lines (by statement) for rep 0.
import { spawn, spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
const ROOT = process.env.BENCH_DIR, NODE = process.env.BENCH_NODE || 'node', TREE = process.env.TREE
const mysql = createRequire(process.env.ZB_APP + '/package.json')('mysql2/promise')
const [reps, store, ...arms] = process.argv.slice(2)
const conn = await mysql.createConnection({ host: process.env.ZAPO_TEST_MYSQL_HOST ?? '127.0.0.1', port: Number(process.env.ZAPO_TEST_MYSQL_PORT ?? 3306), user: 'root', password: process.env.ZAPO_TEST_MYSQL_PASSWORD ?? '' })
const VARS = ['Com_stmt_execute', 'Com_stmt_prepare', 'Com_select', 'Com_insert', 'Com_update', 'Com_delete', 'Com_commit', 'Questions', 'Innodb_rows_read', 'Innodb_rows_inserted', 'Innodb_rows_updated', 'Handler_read_key', 'Handler_read_next', 'Handler_read_rnd_next', 'Bytes_sent', 'Bytes_received']
async function snap() {
  const [s] = await conn.query('SHOW GLOBAL STATUS WHERE Variable_name IN (?)', [VARS])
  const [d] = await conn.query("SELECT LEFT(DIGEST_TEXT,140) t, COUNT_STAR c, SUM_ROWS_SENT r, SUM_ROWS_AFFECTED a FROM performance_schema.events_statements_summary_by_digest WHERE SCHEMA_NAME='zapo_test'")
  const [q] = await conn.query('SELECT LEFT(SQL_TEXT,140) t, SUM(COUNT_EXECUTE) c, SUM(SUM_ROWS_SENT) r, SUM(SUM_ROWS_AFFECTED) a FROM performance_schema.prepared_statements_instances GROUP BY 1')
  return { ps: new Map(q.map((x) => [x.t, [Number(x.c), Number(x.r), Number(x.a)]])), st: Object.fromEntries(s.map((x) => [x.Variable_name, Number(x.Value)])), dg: new Map(d.map((x) => [x.t, [Number(x.c), Number(x.r), Number(x.a)]])) }
}
for (let rep = 0; rep < Number(reps); rep++) {
  for (let i = 0; i < arms.length; i++) {
    const a = arms[(i + rep) % arms.length]
    const isNode = a === 'node'
    const label = isNode ? 'node' : a.slice(0, a.indexOf(':'))
    if (spawnSync(NODE, [`${ROOT}/harness/resetdb.mjs`, store], { stdio: 'inherit' }).status !== 0) process.exit(3)
    const cmd = isNode ? [NODE, '--import', 'tsx', `packages/fake-server/bench-messaging-${store}/messaging.bench.ts`] : [a.slice(a.indexOf(':') + 1)]
    const open = new Map()
    let chain = Promise.resolve(), phases = 0
    const code = await new Promise((end) => {
      const p = spawn(cmd[0], cmd.slice(1), { cwd: TREE, env: { ...process.env, ZAPO_BENCH_STORE: store, ZAPO_BENCH_JSON: '1' }, stdio: ['ignore', 'pipe', 'inherit'] })
      let buf = ''
      p.stdout.on('data', (chunk) => {
        buf += chunk
        const lines = buf.split('\n'); buf = lines.pop()
        for (const x of lines) {
          const m = /^\[phase-(begin|end)\] (.+)$/.exec(x)
          if (!m) continue
          const taken = snap(), t = Date.now()
          chain = chain.then(async () => {
            const now = await taken
            if (m[1] === 'begin') { open.set(m[2], { ...now, t }); return }
            const was = open.get(m[2])
            if (!was) return
            phases += 1
            console.log(`PH ${rep} ${label} ${m[2]} wall_ms=${t - was.t} ${VARS.map((v) => `${v}=${now.st[v] - was.st[v]}`).join(' ')}`)
            let c = 0, r = 0, af = 0
            const rows = []
            for (const [k, v] of now.dg) {
              const o = was.dg.get(k) ?? [0, 0, 0]
              if (v[0] === o[0]) continue
              c += v[0] - o[0]; r += v[1] - o[1]; af += v[2] - o[2]
              rows.push([v[0] - o[0], v[1] - o[1], v[2] - o[2], k])
            }
            console.log(`PHSUM ${rep} ${label} ${m[2]} statements=${c} rows_sent=${r} rows_affected=${af}`)
            const ps = []
            for (const [k, v] of now.ps) { const o = was.ps.get(k) ?? [0, 0, 0]; if (v[0] !== o[0]) ps.push([v[0] - o[0], v[1] - o[1], k]) }
            console.log(`PSSUM ${rep} ${label} ${m[2]} executes=${ps.reduce((t, x) => t + x[0], 0)} rows_sent=${ps.reduce((t, x) => t + x[1], 0)} open_statements=${now.ps.size}`)
            if (rep === 0) for (const [n, rs, k] of ps.sort((x, y) => y[1] - x[1] || y[0] - x[0]).slice(0, 25)) console.log(`PS ${label} ${m[2]} n=${n} rows_sent=${rs} | ${k}`)
            if (rep === 0) for (const [n, rs, ra, k] of rows.sort((x, y) => y[1] - x[1] || y[0] - x[0]).slice(0, 25)) console.log(`DG ${label} ${m[2]} n=${n} rows_sent=${rs} rows_affected=${ra} | ${k}`)
          })
        }
      })
      p.on('close', end)
    })
    await chain
    console.log(`RUN ${rep} ${label} exit=${code} phases=${phases}`)
    if (!phases) process.exit(4)
  }
}
await conn.end()
