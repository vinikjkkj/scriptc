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
writeFileSync(hook, `const path = require.resolve(${JSON.stringify(process.env.ZB_APP + '/node_modules/mysql2/lib/base/connection.js')})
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
const names = ['node', ...(isMysql ? ['nodeslow'] : []), ...Object.keys(bins)]
const resetdb = () => {
  if (store === 'sqlite') { for (const s of ['', '-wal', '-shm']) rmSync(sqlitePath + s, { force: true }); return }
  const r = spawnSync(NODE, [`${ROOT}/harness/resetdb.mjs`, store], { stdio: 'inherit' }); if (r.status !== 0) process.exit(3)
}
const db = isMysql ? await req('mysql2/promise').createConnection({ host: process.env.ZAPO_TEST_MYSQL_HOST, port: Number(process.env.ZAPO_TEST_MYSQL_PORT), user: 'root', password: process.env.ZAPO_TEST_MYSQL_PASSWORD ?? '' }) : null
if (db) await db.query("SET GLOBAL log_output='TABLE'")
/** Every stored mailbox message as { m: id, j: thread jid or '', f: from_me or '' }. */
async function stored() {
  if (isMysql) {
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
      if (l.startsWith('LABEND ')) { if (cur && !seenErr.has(n.split('-')[0] + cur)) { seenErr.add(n.split('-')[0] + cur); console.log(`--- first stack of [${cur}] in ${n}`); for (const f of symbolize(bins[n], bt)) console.log('    ' + f) } continue }
      if (l.includes('(+0x')) bt.push(l)
    }
    const [log] = !db ? [[]] : await db.query("SELECT thread_id th, CONVERT(argument USING latin1) a FROM mysql.general_log WHERE argument LIKE '%mailbox_messages%' OR argument LIKE 'COMMIT%' OR argument LIKE 'ROLLBACK%' OR argument LIKE 'START TRANSACTION%'")
    const inserts = log.filter((x) => /^\s*INSERT/i.test(x.a) && /mailbox_messages/.test(x.a))
    const rollbacks = log.filter((x) => /^ROLLBACK/i.test(x.a)).length
    console.log(`LOSS rep=${rep} arm=${n} exit=${r.status} sig=${r.signal} rows=${data.length} recv1=${recv.length} dup1=${lines.filter((l) => l.startsWith('DUP1 ')).length} dupg=${lines.filter((l) => l.startsWith('DUPG ')).length} recv1_not_stored=${recvLost.length} missing_keys=${missing.length} inserts=${inserts.length} rollbacks=${rollbacks} laberr=${[...errs.values()].reduce((a, b) => a + b, 0)}`)
    for (const [k, c] of [...lib].slice(0, 12)) console.log(`  lib x${c} ${k}`)
    for (const [k, c] of [...errs].sort((a, b) => b[1] - a[1]).slice(0, 15)) console.log(`  err x${c} ${k}`)
    for (const x of recvLost.slice(0, 5)) {
      const hit = inserts.filter((s) => s.a.includes(x[2]))
      console.log(`  lost id=${x[2]} jid=${x[1]} in_insert_statements=${hit.length}${hit.map((s) => ` [conn ${s.th}, ${(s.a.match(/'zapo-messaging-bench'/g) || []).length} tuples]`).join('')}`)
    }
    for (const k of missing.slice(0, 5)) console.log(`  missing key ${k}: statements with that jid=${inserts.filter((s) => s.a.includes(k.split(' ')[0])).length}`)
    table.push({ n, rows: data.length, lost: recvLost.length })
    if (recvLost.length || (base && data.length < [...base.values()].reduce((a, b) => a + b, 0))) {
      writeFileSync(`${out}/${n}.${rep}.stderr.txt.gz`, gzipSync(err))
      writeFileSync(`${out}/${n}.${rep}.general.json.gz`, gzipSync(JSON.stringify(log)))
      writeFileSync(`${out}/${n}.${rep}.ids.json.gz`, gzipSync(JSON.stringify([...have])))
    }
  }
}
await db?.end()
console.log('===== LOSS summary: arm | rows per rep | recv ids not stored per rep')
for (const n of names) console.log(`${n} | ${table.filter((x) => x.n === n).map((x) => x.rows).join('/')} | ${table.filter((x) => x.n === n).map((x) => x.lost).join('/')}`)
