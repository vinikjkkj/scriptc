// lab/dynmysql: loss.mjs --out DIR --reps N arm...  (arm = label:binary). Hunts mailbox_messages rows that a compiled run does not store.
// Arms: node, nodeslow (every mysql2 execute delayed 0..40 ms: what zapo itself loses under another timing) and each binary.
// Per run: rows, the recv listener's ids, lib warn/error lines, every runtime-created Error (LABERR), and MySQL's general log.
import { spawnSync } from 'node:child_process'
import { writeFileSync, mkdirSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { gzipSync } from 'node:zlib'
const W = process.env.BENCH_WORK, ROOT = process.env.BENCH_DIR, NODE = process.env.BENCH_NODE || 'node', TREE = process.env.TREE
const args = process.argv.slice(2)
let out = 'out', reps = 10, store = 'mysql'
const bins = {}
for (let i = 0; i < args.length; i++) { const a = args[i]; if (a === '--store') store = args[++i]; else if (a === '--out') out = args[++i]; else if (a === '--reps') reps = Number(args[++i]); else bins[a.slice(0, a.indexOf(':'))] = a.slice(a.indexOf(':') + 1) }
mkdirSync(out, { recursive: true })
const entry = `packages/fake-server/bench-messaging-${store}/messaging.bench.ts`
const isMysql = store === 'mysql'
const sqlitePath = resolve(out, 'bench.sqlite')
const req = createRequire(process.env.ZB_APP + '/package.json')
const hook = `${out}/slow.cjs`
if (isMysql) writeFileSync(hook, `const path = require.resolve(${JSON.stringify(process.env.ZB_APP + '/node_modules/mysql2/lib/base/connection.js')})
const C = require(path)
const proto = (C.BaseConnection || C).prototype
for (const name of ['execute', 'query']) {
  const orig = proto[name]
  proto[name] = function (...a) {
    const cb = a[a.length - 1]
    if (typeof cb !== 'function') return orig.apply(this, a)
    a[a.length - 1] = function (...r) { setTimeout(() => cb.apply(this, r), Math.random() * 40) }
    return orig.apply(this, a)
  }
}
`)
const names = ['node', ...(isMysql && process.env.LOSS_NOSLOW !== '1' ? ['nodeslow'] : []), ...Object.keys(bins)]
// LOSS_COLLIDE_REPS=N: every arm also runs N times with two inbound messages sharing one id (ladder-uniqueids.mjs), arm name +collide
const creps = Number(process.env.LOSS_COLLIDE_REPS || 0)
if (creps) names.push(...names.map((x) => `${x}+collide`))
const resetdb = () => {
  if (store === 'sqlite') { for (const s of ['', '-wal', '-shm']) rmSync(sqlitePath + s, { force: true }); return }
  const r = spawnSync(NODE, [`${ROOT}/harness/resetdb.mjs`, store], { stdio: 'inherit' }); if (r.status !== 0) process.exit(3)
}
const db = isMysql ? await req('mysql2/promise').createConnection({ host: process.env.ZAPO_TEST_MYSQL_HOST, port: Number(process.env.ZAPO_TEST_MYSQL_PORT), user: 'root', password: process.env.ZAPO_TEST_MYSQL_PASSWORD ?? '' }) : null
if (db) await db.query("SET GLOBAL log_output='TABLE'")
const env_ = process.env
/** Every stored mailbox message as { m: id, j: thread jid, f: from_me }. */
async function stored() {
  if (isMysql) {
    const [rows] = await db.query("SELECT TABLE_NAME t FROM information_schema.TABLES WHERE TABLE_SCHEMA='zapo_test' AND TABLE_NAME LIKE '%mailbox_messages'")
    return rows[0] ? (await db.query(`SELECT message_id m, thread_jid j, from_me f FROM zapo_test.\`${rows[0].t}\``))[0] : []
  }
  if (store === 'postgres') {
    const { Client } = req('pg')
    const c = new Client({ host: env_.ZAPO_TEST_PG_HOST, port: Number(env_.ZAPO_TEST_PG_PORT), user: env_.ZAPO_TEST_PG_USER ?? 'postgres', password: env_.ZAPO_TEST_PG_PASSWORD ?? 'test', database: env_.ZAPO_TEST_PG_DATABASE ?? 'zapo_test' })
    await c.connect()
    const t = (await c.query("SELECT schemaname s, tablename t FROM pg_tables WHERE tablename LIKE '%mailbox_messages'")).rows[0]
    const rows = t ? (await c.query(`SELECT message_id m, thread_jid j, from_me::int f FROM "${t.s}"."${t.t}"`)).rows : []
    await c.end()
    return rows
  }
  if (store === 'sqlite') {
    const D = req('better-sqlite3')
    const d = new D(sqlitePath, { readonly: true })
    const rows = d.prepare('SELECT message_id m, thread_jid j, from_me f FROM mailbox_messages').all()
    d.close()
    return rows
  }
  const m = req('ioredis')
  const r = new (m.Redis || m.default || m)({ host: env_.ZAPO_TEST_REDIS_HOST, port: Number(env_.ZAPO_TEST_REDIS_PORT) })
  const rows = []
  let cursor = '0'
  do {
    const [next, keys] = await r.scan(cursor, 'MATCH', '*msg:*', 'COUNT', 1000)
    cursor = next
    for (const k of keys) {
      if (k.includes('msg:idx:') || k.endsWith(':message_bytes') || (await r.type(k)) !== 'hash') continue
      const [j, f] = await r.hmget(k, 'thread_jid', 'from_me')
      rows.push({ m: k.slice(k.lastIndexOf(':') + 1), j, f })
    }
  } while (cursor !== '0')
  r.disconnect()
  return rows
}
const symbolizer = spawnSync('bash', ['-c', 'command -v llvm-symbolizer || ls /usr/lib/llvm-*/bin/llvm-symbolizer | tail -1']).stdout.toString().trim()
function symbolize(bin, lines) {
  const offs = lines.map((l) => /\(\+(0x[0-9a-f]+)\)/.exec(l)?.[1]).filter(Boolean)
  if (!symbolizer || !offs.length) return lines.slice(0, 20)
  const r = spawnSync(symbolizer, [`--obj=${bin}`, '--inlines', '--functions=linkage'], { input: offs.map((o) => '0x' + (Number(o) - 1).toString(16)).join('\n') + '\n', encoding: 'utf8' })
  return r.stdout.split('\n\n').flatMap((b) => { const x = b.split('\n'); return x[0] ? [`${x[0]} ${(x[1] || '').replace(/^.*?\/(node_modules|packages|tree)\//, '$1/')}`] : [] }).slice(0, 30)
}
const seenErr = new Set()
let base = null
const table = []
for (let rep = 0; rep < reps; rep++) {
  for (let i = 0; i < names.length; i++) {
    const n = names[(i + rep) % names.length]
    const arm = n.replace('+collide', '')
    if (n !== arm && rep >= creps) continue
    resetdb()
    if (db) { await db.query("SET GLOBAL general_log='OFF'"); await db.query('TRUNCATE mysql.general_log'); await db.query("SET GLOBAL general_log='ON'") }
    const cmd = bins[arm] ? [bins[arm]] : [NODE, ...(arm === 'nodeslow' ? ['--require', hook] : []), '--import', 'tsx', entry]
    const env = { ...process.env, ZAPO_BENCH_STORE: store, ZAPO_BENCH_SQLITE_PATH: sqlitePath, ZAPO_BENCH_JSON: '1', ZAPO_BENCH_VERBOSE: '1', SCR_LAB_THROWLOG: '1', ZAPO_BENCH_COLLIDE: n === arm ? '0' : '1' }
    const r = spawnSync(cmd[0], cmd.slice(1), { cwd: TREE, env, maxBuffer: 1 << 29, timeout: 600e3, encoding: 'utf8' })
    if (db) await db.query("SET GLOBAL general_log='OFF'")
    const err = r.stderr ?? ''
    const lines = err.split('\n')
    const data = await stored()
    const have = new Set(data.map((x) => String(x.m)))
    const keys = new Map()
    for (const x of data) { const k = `${x.j} ${x.f}`; keys.set(k, (keys.get(k) || 0) + 1) }
    if (!base && n === 'node') base = keys
    const missing = []
    if (base) for (const [k, c] of base) for (let q = keys.get(k) || 0; q < c; q++) missing.push(k)
    const recv = lines.filter((l) => l.startsWith('RECV1 ')).map((l) => l.split(' '))
    const recvLost = recv.filter((x) => !have.has(x[2]))
    const lib = new Map()
    for (const l of lines) if (l.startsWith('[lib ') || /^(Uncaught|TypeError|RangeError|Error)/.test(l)) lib.set(l.slice(0, 160), (lib.get(l.slice(0, 160)) || 0) + 1)
    const errs = new Map()
    let cur = null, bt = []
    for (const l of lines) {
      const m = /^LABERR \d+ (.*)$/.exec(l)
      if (m) { errs.set(m[1], (errs.get(m[1]) || 0) + 1); cur = m[1]; continue }
      if (l.startsWith('LABBT ')) { bt = []; continue }
      if (l.startsWith('LABEND ')) { if (cur && !seenErr.has(n.split('-')[0] + cur)) { seenErr.add(n.split('-')[0] + cur); console.log(`--- first stack of [${cur}] in ${n}`); for (const f of symbolize(bins[arm], bt)) console.log('    ' + f) } continue }
      if (l.includes('(+0x')) bt.push(l)
    }
    const [log] = !db ? [[]] : await db.query("SELECT thread_id th, CONVERT(argument USING latin1) a FROM mysql.general_log WHERE argument LIKE '%mailbox_messages%' OR argument LIKE 'COMMIT%' OR argument LIKE 'ROLLBACK%' OR argument LIKE 'START TRANSACTION%'")
    const inserts = log.filter((x) => /^\s*INSERT/i.test(x.a) && /mailbox_messages/.test(x.a))
    const rollbacks = log.filter((x) => /^ROLLBACK/i.test(x.a)).length
    console.log(`LOSS rep=${rep} arm=${n} exit=${r.status} sig=${r.signal} rows=${data.length} recv1=${recv.length} own_ids=${recv.filter((x) => /^3EB0(000000|C0111DE)/.test(x[2])).length} shared_ids=${recv.length - new Set(recv.map((x) => x[2])).size} dup1=${lines.filter((l) => l.startsWith('DUP1 ')).length} dupg=${lines.filter((l) => l.startsWith('DUPG ')).length} recv1_not_stored=${recvLost.length} missing_keys=${missing.length} inserts=${inserts.length} rollbacks=${rollbacks} laberr=${[...errs.values()].reduce((a, b) => a + b, 0)}`)
    for (const [k, c] of [...lib].slice(0, 12)) console.log(`  lib x${c} ${k}`)
    for (const [k, c] of [...errs].sort((a, b) => b[1] - a[1]).slice(0, 15)) console.log(`  err x${c} ${k}`)
    for (const x of recvLost.slice(0, 5)) {
      const hit = inserts.filter((s) => s.a.includes(x[2]))
      console.log(`  lost id=${x[2]} jid=${x[1]} in_insert_statements=${hit.length}${hit.map((s) => ` [conn ${s.th}, ${(s.a.match(/'zapo-messaging-bench'/g) || []).length} tuples]`).join('')}`)
    }
    for (const k of missing.slice(0, 5)) console.log(`  missing key ${k}: statements with that jid=${inserts.filter((s) => s.a.includes(k.split(' ')[0])).length}`)
    table.push({ n, rows: data.length, lost: recvLost.length })
    if (recvLost.length || (base && data.length < [...base.values()].reduce((x, y) => x + y, 0))) {
      writeFileSync(`${out}/${n}.${rep}.stderr.txt.gz`, gzipSync(err))
      writeFileSync(`${out}/${n}.${rep}.general.json.gz`, gzipSync(JSON.stringify(log)))
      writeFileSync(`${out}/${n}.${rep}.ids.json.gz`, gzipSync(JSON.stringify([...have])))
    }
  }
}
await db?.end()
console.log('===== LOSS summary: arm | rows per rep | recv ids not stored per rep')
for (const n of names) console.log(`${n} | ${table.filter((x) => x.n === n).map((x) => x.rows).join('/')} | ${table.filter((x) => x.n === n).map((x) => x.lost).join('/')}`)
