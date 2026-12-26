// lab/dynmysql: delay-other.mjs REPS STORE node|label:binary... (postgres, redis, sqlite; lab/cpucore's mysql measure for the other stores).
// recv_1to1 only, one process per (rep, arm) on an empty store. Delay = the listener's RECVT line -> the server's arrival of the first write that
// carries the message id: postgres log_statement=all (server log through docker logs), redis MONITOR, sqlite the first 1 ms poll that sees the row
// committed (the database is a file in the process: there is no server arrival).
import { spawn, spawnSync, execFileSync } from 'node:child_process'
import { existsSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
const ROOT = process.env.BENCH_DIR, NODE = process.env.BENCH_NODE || 'node', TREE = process.env.TREE
const req = createRequire(process.env.ZB_APP + '/package.json')
const [reps, store, ...arms] = process.argv.slice(2)
const ID = /3EB0[0-9A-F]{19}/g
const pct = (v, p) => (v.length ? v[Math.min(v.length - 1, Math.floor(p * v.length))] : '-')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

let pgAdmin, pgBox
if (store === 'postgres') {
  const pg = req('pg')
  pgAdmin = new pg.Client({ host: process.env.ZAPO_TEST_PG_HOST ?? '127.0.0.1', port: Number(process.env.ZAPO_TEST_PG_PORT ?? 5432), user: 'postgres', password: process.env.ZAPO_TEST_PG_PASSWORD ?? 'x', database: 'postgres' })
  await pgAdmin.connect()
  pgBox = execFileSync('docker', ['ps', '-q', '--filter', 'ancestor=postgres:17']).toString().trim().split('\n')[0]
  if (!pgBox) { console.error('no postgres container'); process.exit(3) }
}
const pgLog = async (on) => { await pgAdmin.query(`ALTER SYSTEM SET log_statement = '${on ? 'all' : 'none'}'`); await pgAdmin.query('SELECT pg_reload_conf()'); await sleep(500) }

async function watch(sqlitePath) {
  const seen = [] // {t, ids, cmd}
  if (store === 'redis') {
    const { Redis } = req('ioredis')
    const c = new Redis({ host: process.env.ZAPO_TEST_REDIS_HOST ?? '127.0.0.1', port: Number(process.env.ZAPO_TEST_REDIS_PORT ?? 6379) })
    const mon = await c.monitor()
    const pkCmds = {}
    mon.on('monitor', (time, args) => {
      const cmd = String(args[0]).toUpperCase()
      if (/^(H?M?GET|HGETALL|EXISTS|TTL|PTTL|SCAN|ZSCORE|ZRANGE\w*|SMEMBERS|SISMEMBER|INFO|PING|HEXISTS|LRANGE|MONITOR|AUTH|SELECT|CLIENT|FLUSHALL)$/.test(cmd)) return
      if (/prekey/i.test(String(args[1] ?? ''))) pkCmds[cmd] = (pkCmds[cmd] ?? 0) + 1
      const ids = [...new Set(args.join(' ').match(ID) ?? [])]
      if (ids.length) seen.push({ t: Number(time) * 1000, ids, cmd })
    })
    return { stop: async () => { await sleep(500); mon.disconnect(); c.disconnect(); console.log(`CTPREKEY redis write commands on prekey keys ${JSON.stringify(pkCmds)}`); return seen } }
  }
  if (store === 'postgres') {
    await pgLog(true)
    const since = new Date().toISOString()
    return { stop: async () => {
      await pgLog(false)
      const r = spawnSync('docker', ['logs', '--since', since, pgBox], { maxBuffer: 1 << 29 })
      const entries = []
      for (const l of (r.stderr.toString() + r.stdout.toString()).split('\n')) {
        const m = /^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d+) UTC \[(\d+)\] (\w+):\s+(.*)$/.exec(l)
        if (!m) { if (entries.length) entries.at(-1).q += ' ' + l; continue }
        entries.push({ t: Date.parse(m[1].replace(' ', 'T') + 'Z'), pid: m[2], kind: m[3], q: m[4] })
      }
      const last = new Map()
      for (const e of entries) {
        if (e.kind === 'LOG' && /^(statement|execute [^:]*):/.test(e.q)) last.set(e.pid, e)
        else if (e.kind === 'DETAIL' && last.has(e.pid)) last.get(e.pid).q += ' ' + e.q
      }
      for (const e of entries) {
        if (e.kind !== 'LOG' || !/INSERT\s+INTO\s+\S*mailbox_messages/i.test(e.q)) continue
        const ids = [...new Set(e.q.match(ID) ?? [])]
        if (ids.length) seen.push({ t: e.t, ids, cmd: 'INSERT' })
      }
      const pk = []
      for (const e of entries) {
        const m = e.kind === 'LOG' && /INSERT\s+INTO\s+\S*prekey\S*\s*\(([^)]*)\)/i.exec(e.q)
        if (m) pk.push(Math.round((e.q.match(/\$\d+ = /g) ?? []).length / m[1].split(',').length))
      }
      console.log(`CTPREKEY inserts=${pk.length} rows=${pk.reduce((a, b) => a + b, 0)} batches_top=${pk.sort((a, b) => b - a).slice(0, 12).join(',')}`)
      console.log(`CTLOG entries=${entries.length} inserts_with_ids=${seen.length}`)
      return seen
    } }
  }
  const { DatabaseSync } = await import('node:sqlite')
  let db, tables, done = false
  const have = new Set()
  const poll = () => {
    try {
      if (!db) { if (!existsSync(sqlitePath)) return; db = new DatabaseSync(sqlitePath, { readOnly: true }) }
      if (!tables?.length) tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE '%mailbox_messages%'").all().map((r) => r.name)
      for (const n of tables ?? []) {
        const rows = db.prepare(`SELECT * FROM "${n}"`).all()
        if (rows.length === have.size) continue
        const t = Date.now(), ids = []
        for (const row of rows) for (const v of Object.values(row)) if (typeof v === 'string') for (const id of v.match(ID) ?? []) if (!have.has(id)) { have.add(id); ids.push(id) }
        if (ids.length) seen.push({ t, ids, cmd: 'commit-seen' })
      }
    } catch { /* busy or not there yet: the next poll */ }
  }
  const timer = setInterval(() => { if (!done) poll() }, 1)
  return { stop: async () => { await sleep(100); poll(); done = true; clearInterval(timer); db?.close(); return seen } }
}

let rc = 0
for (let rep = 0; rep < Number(reps); rep++) for (let i = 0; i < arms.length; i++) {
  const a = arms[(i + rep) % arms.length]
  const isNode = a === 'node', label = isNode ? 'node' : a.slice(0, a.indexOf(':'))
  if (spawnSync(NODE, [`${ROOT}/harness/resetdb.mjs`, store], { stdio: 'inherit' }).status !== 0) process.exit(3)
  const sqlitePath = `/tmp/ct-${label}-${rep}.sqlite`
  for (const s of ['', '-wal', '-shm']) rmSync(sqlitePath + s, { force: true })
  const w = await watch(sqlitePath)
  const cmd = isNode ? [NODE, '--import', 'tsx', `packages/fake-server/bench-messaging-${store}/messaging.bench.ts`] : [a.slice(a.indexOf(':') + 1)]
  const env = { ...process.env, ZAPO_BENCH_STORE: store, ZAPO_BENCH_JSON: '1', ZAPO_BENCH_SCENARIOS: 'recv_1to1' }
  if (store === 'sqlite') env.ZAPO_BENCH_SQLITE_PATH = sqlitePath
  let errs = ''
  const code = await new Promise((end) => {
    const p = spawn(cmd[0], cmd.slice(1), { cwd: TREE, env, stdio: ['ignore', 'ignore', 'pipe'] })
    p.stderr.on('data', (d) => { errs += d })
    const timer = setTimeout(() => p.kill('SIGKILL'), 600000)
    p.on('close', (c) => { clearTimeout(timer); end(c) })
  })
  const writes = (await w.stop()).sort((x, y) => x.t - y.t)
  const recv = new Map()
  for (const m of errs.matchAll(/^RECVT (\S+) (\d+)$/gm)) if (!recv.has(m[1])) recv.set(m[1], Number(m[2]))
  const first = new Map()
  for (const r of writes) for (const id of r.ids) if (!first.has(id)) first.set(id, r.t)
  const d = [...recv].filter(([id]) => first.has(id)).map(([id, t]) => Math.round(first.get(id) - t)).sort((x, y) => x - y)
  const t0 = Math.min(...recv.values()), t1 = Math.max(...recv.values())
  // rows per write counts only ids this process received; a write here is one that carries at least one of them
  const own = writes.map((r) => ({ t: r.t, cmd: r.cmd, n: r.ids.filter((id) => recv.has(id)).length })).filter((r) => r.n)
  const late = own.filter((r) => r.t > t1)
  const cmds = {}
  for (const r of own) cmds[r.cmd] = (cmds[r.cmd] ?? 0) + 1
  console.log(`CTDELAY ${store} ${label} ${rep} exit=${code} received=${recv.size} written_of_those=${d.length} delay_ms p50=${pct(d, 0.5)} p90=${pct(d, 0.9)} p99=${pct(d, 0.99)} min=${d[0] ?? '-'} max=${d.at(-1) ?? '-'} | receive_span_ms=${t1 - t0} writes=${own.length} ${JSON.stringify(cmds)} rows_per_write_top=${own.map((r) => r.n).sort((x, y) => y - x).slice(0, 12).join(',')} writes_after_last_receive=${late.length} rows_after_last_receive=${late.reduce((s, r) => s + r.n, 0)}`)
  console.log(`CTBATCH ${store} ${label} ${rep} ms_after_first_receive:rows ${own.slice(0, 30).map((r) => `${Math.round(r.t - t0)}:${r.n}`).join(' ')}`)
  if (code !== 0) { console.log(`CTERR ${label} ${rep} ${errs.slice(-600).replace(/\n/g, ' / ')}`); rc = 1 }
}
await pgAdmin?.end()
process.exit(rc)
