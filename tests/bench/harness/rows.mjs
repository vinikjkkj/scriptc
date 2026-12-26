// lab/dynmysql-rows: rows.mjs --out DIR --reps N arm...  (arm = label:binary)
// Same messaging-mysql run on Node, on the compiled binaries and on two planted Node runs that drop one write; after each run the
// FINAL content of every table of zapo_test is read back, with the server's per-table row operations and statement digests.
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'
const W = process.env.BENCH_WORK, ROOT = process.env.BENCH_DIR, NODE = process.env.BENCH_NODE || 'node', TREE = process.env.TREE
const args = process.argv.slice(2)
let out = 'out', reps = 3
const bins = {}
for (let i = 0; i < args.length; i++) { const a = args[i]; if (a === '--store') i++; else if (a === '--out') out = args[++i]; else if (a === '--reps') reps = Number(args[++i]); else bins[a.slice(0, a.indexOf(':'))] = a.slice(a.indexOf(':') + 1) }
mkdirSync(out, { recursive: true })
const entry = 'packages/fake-server/bench-messaging-mysql/messaging.bench.ts'
const req = createRequire(process.env.ZB_APP + '/package.json')
// the planted runs: the third statement that writes PLANT_TABLE is replaced by `DO 0`
const hook = `${out}/plant-drop.cjs`
writeFileSync(hook, `const path = require.resolve(${JSON.stringify(process.env.ZB_APP + '/node_modules/mysql2/lib/base/connection.js')})
const C = require(path)
const proto = (C.BaseConnection || C).prototype
const re = new RegExp('^\\\\s*INSERT\\\\s+(IGNORE\\\\s+)?INTO\\\\s+\\\\S*' + process.env.PLANT_TABLE, 'i')
let seen = 0
for (const name of ['execute', 'query']) {
  const orig = proto[name]
  if (typeof orig !== 'function') throw new Error('plant: no ' + name)
  proto[name] = function (sql, values, cb) {
    const text = typeof sql === 'string' ? sql : sql && sql.sql
    if (typeof text === 'string' && re.test(text) && ++seen === 3) {
      const done = typeof cb === 'function' ? cb : typeof values === 'function' ? values : undefined
      process.stderr.write('PLANT dropped one write to ' + process.env.PLANT_TABLE + '\\n')
      return orig.call(this, 'DO 0', [], done)
    }
    return orig.apply(this, arguments)
  }
}
`)
const ARMS = { node: { node: true }, prof: { bin: bins.cand }, plain: { bin: bins.plain }, dropmsg: { node: true, plant: 'mailbox_messages' }, dropsess: { node: true, plant: 'sender_key_distribution' } }
const names = Object.keys(ARMS).filter((n) => ARMS[n].node || ARMS[n].bin)
const resetdb = () => { const r = spawnSync(NODE, [`${ROOT}/harness/resetdb.mjs`, 'mysql'], { stdio: 'inherit' }); if (r.status !== 0) process.exit(3) }
const mysql = req('mysql2/promise')
const db = await mysql.createConnection({ host: process.env.ZAPO_TEST_MYSQL_HOST, port: Number(process.env.ZAPO_TEST_MYSQL_PORT), user: 'root', password: process.env.ZAPO_TEST_MYSQL_PASSWORD ?? '' })
const KEYS = ['Questions', 'Com_select', 'Com_insert', 'Com_update', 'Com_delete', 'Com_begin', 'Com_commit', 'Com_rollback', 'Com_stmt_prepare', 'Com_stmt_execute', 'Connections', 'Bytes_received', 'Handler_write']
const status = async () => { const [rows] = await db.query('SHOW GLOBAL STATUS'); return Object.fromEntries(rows.filter((r) => KEYS.includes(r.Variable_name)).map((r) => [r.Variable_name, Number(r.Value)])) }
const hash = (xs) => createHash('sha256').update(xs.join('\n')).digest('hex').slice(0, 16)
const commonPrefix = (xs) => { let p = xs[0] ?? ''; for (const x of xs) while (!x.startsWith(p)) p = p.slice(0, -1); return p }
async function dump() {
  const [ts] = await db.query("SELECT TABLE_NAME t FROM information_schema.TABLES WHERE TABLE_SCHEMA='zapo_test' ORDER BY 1")
  const prefix = commonPrefix(ts.map((x) => x.t))
  const tables = {}
  for (const { t } of ts) {
    const [cs] = await db.query("SELECT COLUMN_NAME c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA='zapo_test' AND TABLE_NAME=? ORDER BY ORDINAL_POSITION", [t])
    const cols = cs.map((x) => x.c)
    const [rows] = await db.query({ sql: `SELECT ${cols.map((c) => `HEX(\`${c}\`)`).join(',')} FROM zapo_test.\`${t}\``, rowsAsArray: true })
    tables[t.slice(prefix.length)] = { cols, rows }
  }
  const [io] = await db.query("SELECT OBJECT_NAME t, COUNT_INSERT i, COUNT_UPDATE u, COUNT_DELETE d FROM performance_schema.table_io_waits_summary_by_table WHERE OBJECT_SCHEMA='zapo_test'")
  const writes = Object.fromEntries(io.map((x) => [x.t.slice(prefix.length), [Number(x.i), Number(x.u), Number(x.d)]]))
  const [dg] = await db.query("SELECT DIGEST_TEXT q, COUNT_STAR n, SUM_ROWS_AFFECTED a, SUM_ERRORS e FROM performance_schema.events_statements_summary_by_digest WHERE SCHEMA_NAME='zapo_test'")
  const digests = {}
  for (const x of dg) { const q = String(x.q).split(prefix).join('').slice(0, 90); const d = (digests[q] ??= [0, 0, 0]); d[0] += Number(x.n); d[1] += Number(x.a); d[2] += Number(x.e) }
  return { prefix, tables, writes, digests }
}
const results = []
for (let rep = 0; rep < reps; rep++) {
  for (let i = 0; i < names.length; i++) {
    const n = names[(i + rep) % names.length], a = ARMS[n]
    if (a.plant && rep > 0) continue
    resetdb()
    await db.query('TRUNCATE performance_schema.events_statements_summary_by_digest')
    const s0 = await status()
    const pj = `${out}/${n}.${rep}.pmon.json`
    const cmd = a.node ? [NODE, ...(a.plant ? ['--require', hook] : []), '--import', 'tsx', entry] : [a.bin]
    const env = { ...process.env, ZAPO_BENCH_STORE: 'mysql', ZAPO_BENCH_JSON: '1', ...(a.plant ? { PLANT_TABLE: a.plant } : {}) }
    const r = spawnSync(`${W}/pmon`, ['-o', pj, '--', ...cmd], { cwd: TREE, env, maxBuffer: 1 << 28, timeout: 3600e3 })
    const s1 = await status()
    const pm = JSON.parse(readFileSync(pj, 'utf8'))
    const err = String(r.stderr)
    writeFileSync(`${out}/${n}.${rep}.stdout.txt`, r.stdout)
    writeFileSync(`${out}/${n}.${rep}.stderr.txt`, err)
    const d = await dump()
    writeFileSync(`${out}/${n}.${rep}.tables.json.gz`, gzipSync(JSON.stringify(d.tables)))
    const status_d = Object.fromEntries(Object.keys(s1).map((k) => [k, s1[k] - s0[k]]))
    results.push({ n, rep, exit: pm.exit, cpu: pm.cpu_self_ms, wall: pm.wall_ms, status: status_d, ...d })
    console.log(`run ${n} rep ${rep} exit=${pm.exit} cpu_self=${Math.round(pm.cpu_self_ms)} wall=${pm.wall_ms} tables=${Object.keys(d.tables).length} plant=${err.split('\n').filter((l) => l.startsWith('PLANT')).length}`)
    if (pm.exit !== 0) console.log(err.slice(-2000))
  }
}
await db.end()
const of = (n) => results.filter((r) => r.n === n)
const line = (k, f) => console.log([k, ...names.map((n) => of(n).map(f).join('/'))].join(' | '))
console.log(`===== ROWS1 server counters per run =====\ncounter | ${names.join(' | ')}`)
for (const k of KEYS) line(k, (r) => r.status[k])
line('cpu_self_ms', (r) => Math.round(r.cpu))
const tnames = [...new Set(results.flatMap((r) => Object.keys(r.tables)))].sort()
console.log(`===== ROWS2 rows per table at the end =====\ntable | ${names.join(' | ')}`)
for (const t of tnames) line(t, (r) => r.tables[t]?.rows.length ?? '-')
console.log(`===== ROWS3 server row operations per table (insert:update:delete) =====\ntable | ${names.join(' | ')}`)
for (const t of tnames) line(t, (r) => (r.writes[t] ?? [0, 0, 0]).join(':'))
console.log('===== ROWS4 column content: metrics that Node repeats exactly in all reps must match in every run =====')
// per column: nulls, distinct values, digest of the sorted values, digest of the sorted value lengths
const metrics = (r, t, ci) => {
  const rows = r.tables[t]?.rows ?? [], v = rows.map((x) => x[ci] ?? '\\N')
  return { nulls: v.filter((x) => x === '\\N').length, distinct: new Set(v).size, values: hash([...v].sort()), lengths: hash(v.map((x) => x.length).sort((a, b) => a - b)) }
}
const stableCols = {}
for (const t of tnames) {
  const cols = of('node')[0].tables[t]?.cols ?? []
  stableCols[t] = []
  cols.forEach((c, ci) => {
    const node = of('node').map((r) => metrics(r, t, ci))
    const unstable = []
    for (const m of ['nulls', 'distinct', 'values', 'lengths']) {
      if (new Set(node.map((x) => x[m])).size > 1) { unstable.push(m); continue }
      if (m === 'values') stableCols[t].push(ci)
      for (const n of names) for (const r of of(n)) { const got = metrics(r, t, ci)[m]; if (got !== node[0][m]) console.log(`DIFF ${n}.${r.rep} ${t}.${c} ${m}: node=${node[0][m]} got=${got}`) }
    }
    if (unstable.length) console.log(`node varies: ${t}.${c} [${unstable.join(',')}]`)
  })
}
console.log('===== ROWS5 whole-row digest over the columns Node repeats =====')
for (const t of tnames) {
  const cs = stableCols[t]
  const dg = (r) => hash((r.tables[t]?.rows ?? []).map((x) => cs.map((i) => x[i] ?? '\\N').join(',')).sort())
  const node = new Set(of('node').map(dg))
  console.log(`${t} stable_cols=${cs.map((i) => of('node')[0].tables[t].cols[i]).join(',')} node_repeats=${node.size === 1}`)
  if (node.size === 1) for (const n of names) for (const r of of(n)) if (dg(r) !== [...node][0]) console.log(`DIFF ${n}.${r.rep} ${t} rows`)
}
console.log('===== ROWS6 statement digests: executions:rows_affected:errors =====')
const qs = [...new Set(results.flatMap((r) => Object.keys(r.digests)))].sort()
console.log(`${names.join(' | ')} | statement`)
for (const q of qs) console.log(`${names.map((n) => of(n).map((r) => (r.digests[q] ?? [0, 0, 0]).join(':')).join('/')).join(' | ')} | ${q}`)
