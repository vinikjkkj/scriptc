// lab/dynmysql: prepcount.mjs arm... (node | label:binary). One run per arm with MySQL's general log on: Prepare / Execute / Close stmt /
// Query per scenario, distinct prepared texts, and the statements prepared most often. Phases come from the bench's [phase-begin] lines.
import { spawn, spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
const ROOT = process.env.BENCH_DIR, NODE = process.env.BENCH_NODE || 'node', TREE = process.env.TREE
const req = createRequire(process.env.ZB_APP + '/package.json')
const db = await req('mysql2/promise').createConnection({ host: process.env.ZAPO_TEST_MYSQL_HOST, port: Number(process.env.ZAPO_TEST_MYSQL_PORT), user: 'root', password: process.env.ZAPO_TEST_MYSQL_PASSWORD ?? '' })
await db.query("SET GLOBAL log_output='TABLE'")
const shape = (s) => s.replace(/\s+/g, ' ').replace(/(\((?:\?,\s?)*\?\))(?:,\s?\1)+/g, (m, g) => `${g} x${m.split(g).length - 1}`).replace(/\?(?:,\s?\?){3,}/g, (m) => `?*${m.split('?').length - 1}`)
for (const a of process.argv.slice(2)) {
  const label = a === 'node' ? 'node' : a.slice(0, a.indexOf(':'))
  const cmd = a === 'node' ? [NODE, '--import', 'tsx', 'packages/fake-server/bench-messaging-mysql/messaging.bench.ts'] : [a.slice(a.indexOf(':') + 1)]
  if (spawnSync(NODE, [`${ROOT}/harness/resetdb.mjs`, 'mysql'], { stdio: 'inherit' }).status !== 0) process.exit(3)
  await db.query("SET GLOBAL general_log='OFF'"); await db.query('TRUNCATE mysql.general_log'); await db.query("SET GLOBAL general_log='ON'")
  const marks = [], snaps = []
  const snap = async (m) => { const [rows] = await db.query("SHOW GLOBAL STATUS WHERE Variable_name IN ('Bytes_received','Bytes_sent','Com_stmt_execute','Innodb_rows_read','Innodb_rows_inserted','Innodb_rows_updated','Innodb_rows_deleted')"); snaps.push({ m, v: Object.fromEntries(rows.map((r) => [r.Variable_name, Number(r.Value)])) }) }
  const code = await new Promise((done) => {
    const p = spawn(cmd[0], cmd.slice(1), { cwd: TREE, env: { ...process.env, ZAPO_BENCH_STORE: 'mysql', ZAPO_BENCH_JSON: '1' }, stdio: ['ignore', 'pipe', 'pipe'] })
    let buf = ''
    const on = (d) => { buf += d; const l = buf.split('\n'); buf = l.pop(); for (const x of l) { const m = /^\[phase-(begin|end)\] (\w+)/.exec(x); if (m) { marks.push({ kind: m[1], name: m[2], t: Date.now() / 1000 }); void snap(`${m[1]} ${m[2]}`) } } }
    p.stdout.on('data', on); p.stderr.resume(); p.on('close', done)
  })
  await db.query("SET GLOBAL general_log='OFF'")
  for (const s of snaps) if (s.m.startsWith('begin ')) { const e = snaps.find((x) => x.m === `end ${s.m.slice(6)}`); if (e) console.log(`PREP arm=${label} status phase=${s.m.slice(6)} ${Object.keys(s.v).map((k) => `${k}=${e.v[k] - s.v[k]}`).join(' ')}`) }
  const [log] = await db.query("SELECT UNIX_TIMESTAMP(event_time) t, thread_id th, command_type c, CONVERT(argument USING latin1) a FROM mysql.general_log WHERE command_type IN ('Prepare','Execute','Close stmt','Query')")
  const phaseAt = (t) => { let cur = 'setup'; for (const m of marks) { if (m.t > t) break; cur = m.kind === 'begin' ? m.name : 'between' } return cur }
  const per = new Map()
  for (const r of log) {
    const k = phaseAt(Number(r.t))
    const e = per.get(k) ?? per.set(k, { Prepare: 0, Execute: 0, 'Close stmt': 0, Query: 0, texts: new Set(), conns: new Set() }).get(k)
    e[r.c] += 1; e.conns.add(r.th)
    if (r.c === 'Prepare') e.texts.add(r.a)
  }
  const tot = (c) => log.filter((r) => r.c === c).length
  console.log(`PREP arm=${label} exit=${code} marks=${marks.length} prepare=${tot('Prepare')} execute=${tot('Execute')} close=${tot('Close stmt')} query=${tot('Query')} distinct_prepared=${new Set(log.filter((r) => r.c === 'Prepare').map((r) => r.a)).size} connections=${new Set(log.map((r) => r.th)).size}`)
  for (const [k, e] of per) console.log(`PREP arm=${label} phase=${k} prepare=${e.Prepare} execute=${e.Execute} close=${e['Close stmt']} query=${e.Query} distinct_prepared=${e.texts.size} connections=${e.conns.size}`)
  const by = new Map()
  for (const r of log) if (r.c === 'Prepare') { const s = shape(r.a); by.set(s, (by.get(s) || 0) + 1) }
  for (const [s, c] of [...by].sort((x, y) => y[1] - x[1]).slice(0, 8)) console.log(`PREP arm=${label}   x${c} ${s.slice(0, 150)}`)
}
await db.end()
