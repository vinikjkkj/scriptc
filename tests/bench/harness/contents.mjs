// lab/cpucore: contents.mjs REPS STORE node|label:binary... (mysql only). One bench process per (scenario, rep, arm) on an empty database; after it
// has exited (client disconnected, store destroyed, write-behind flushed) every table is read. Per table: row count; per column a digest of the
// sorted values; a column whose digest differs between the node reps is volatile (listed) and the others are compared to node's; the message texts
// found in any value are compared as sets. CT lines per run, CTCOL/CTTXT/CTVERDICT lines at the end.
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { gzipSync } from 'node:zlib'
const ROOT = process.env.BENCH_DIR, NODE = process.env.BENCH_NODE || 'node', TREE = process.env.TREE
const OUT = `${process.env.BENCH_WORK}/result/contents`
mkdirSync(OUT, { recursive: true })
const mysql = createRequire(process.env.ZB_APP + '/package.json')('mysql2/promise')
const [reps, store, ...arms] = process.argv.slice(2)
const conn = await mysql.createConnection({ host: process.env.ZAPO_TEST_MYSQL_HOST ?? '127.0.0.1', port: Number(process.env.ZAPO_TEST_MYSQL_PORT ?? 3306), user: 'root', password: process.env.ZAPO_TEST_MYSQL_PASSWORD ?? '', supportBigNumbers: true, bigNumberStrings: true })
const VARS = ['Innodb_rows_inserted', 'Innodb_rows_updated', 'Innodb_rows_deleted', 'Com_stmt_execute']
const status = async () => Object.fromEntries((await conn.query('SHOW GLOBAL STATUS WHERE Variable_name IN (?)', [VARS]))[0].map((r) => [r.Variable_name, Number(r.Value)]))
const ser = (v) => v === null ? 'N' : Buffer.isBuffer(v) ? 'x' + v.toString('hex') : v instanceof Date ? v.toISOString() : typeof v === 'object' ? JSON.stringify(v) : String(v)
const sha = (l) => createHash('sha1').update(l.join('\u0001')).digest('hex').slice(0, 12)
const TEXT = /bench (?:send|recv|gsend|grecv) \d+(?:-\d+)?|warmup-recv \d+|warmup/g
async function dump() {
  const [t] = await conn.query("SELECT table_name AS t FROM information_schema.tables WHERE table_schema='zapo_test' ORDER BY table_name")
  const out = {}
  for (const { t: full } of t) {
    const [rows, fields] = await conn.query(`SELECT * FROM zapo_test.\`${full}\``)
    const cols = fields.map((f) => f.name)
    const texts = new Set()
    for (const r of rows) for (const c of cols) { const v = r[c]; if (v !== null) for (const m of (Buffer.isBuffer(v) ? v.toString('latin1') : String(v)).match(TEXT) ?? []) texts.add(m) }
    out[full.replace(/^bench_[0-9a-z]+_[0-9a-z]+_mysql_/, '')] = { cols, rows: rows.map((r) => cols.map((c) => ser(r[c]))), texts: [...texts].sort() }
  }
  return out
}
const runs = []
// DELAY=1: receive time (the listener's RECVT line) against the server's arrival of the INSERT that carries the message id (general log)
const DELAY = process.env.DELAY === '1'
const pct = (v, p) => v.length ? v[Math.min(v.length - 1, Math.floor(p * v.length))] : '-'
async function delays(scenario, label, rep, errs) {
  const [log] = await conn.query("SELECT UNIX_TIMESTAMP(event_time) * 1000 AS t, CONVERT(argument USING latin1) AS q FROM mysql.general_log WHERE command_type = 'Execute' AND argument LIKE 'INSERT%mailbox\\_messages%' ORDER BY event_time")
  const recv = new Map()
  for (const m of errs.matchAll(/^RECVT (\S+) (\d+)$/gm)) if (!recv.has(m[1])) recv.set(m[1], Number(m[2]))
  const first = new Map(), batches = []
  for (const r of log) {
    const ids = [...new Set(r.q.match(/3EB0[0-9A-F]{19}/g) ?? [])]
    batches.push([Number(r.t), ids.length])
    for (const id of ids) if (!first.has(id)) first.set(id, Number(r.t))
  }
  const d = [...recv].filter(([id]) => first.has(id)).map(([id, t]) => first.get(id) - t).sort((a, b) => a - b)
  const t0 = Math.min(...recv.values()), t1 = Math.max(...recv.values())
  console.log(`CTDELAY ${scenario} ${label} ${rep} received=${recv.size} inserted_of_those=${d.length} delay_ms p50=${pct(d, 0.5)} p90=${pct(d, 0.9)} p99=${pct(d, 0.99)} max=${d.at(-1) ?? '-'} | receive_span_ms=${t1 - t0} inserts=${batches.length} rows_per_insert=${batches.map((b) => b[1]).sort((a, b) => b - a).slice(0, 12).join(',')} inserts_after_last_receive=${batches.filter((b) => b[0] > t1).length} rows_after_last_receive=${batches.filter((b) => b[0] > t1).reduce((s, b) => s + b[1], 0)}`)
  // the order of the work: statements by verb and table per 200 ms from the first receive, and the frame queue's own state
  const [all] = await conn.query("SELECT UNIX_TIMESTAMP(event_time) * 1000 AS t, CONVERT(LEFT(argument, 200) USING latin1) AS q FROM mysql.general_log WHERE command_type = 'Execute' ORDER BY event_time")
  const kinds = new Map(), rows = new Map()
  for (const r of all) {
    const m = r.q.match(/^\s*(SELECT|INSERT|UPDATE|DELETE)\b[\s\S]*?\b(?:FROM|INTO|UPDATE)?\s*`?bench_[0-9a-z]+_[0-9a-z]+_mysql_([a-z_]+)/i) ?? r.q.match(/^\s*(\w+)[\s\S]*?mysql_([a-z_]+)/)
    const k = m ? `${m[1].toUpperCase().slice(0, 3)}.${m[2]}` : 'other'
    kinds.set(k, (kinds.get(k) ?? 0) + 1)
    const b = Math.floor((Number(r.t) - t0) / 200)
    if (b < -5 || b > 30) continue
    const x = rows.get(b) ?? new Map(); x.set(k, (x.get(k) ?? 0) + 1); rows.set(b, x)
  }
  const top = [...kinds].sort((a, b) => b[1] - a[1]).slice(0, 14)
  console.log(`CTKINDS ${scenario} ${label} ${rep} ${top.map(([k, n], i) => `${i}=${k}:${n}`).join(' ')}`)
  const q = [...errs.matchAll(/^BTQ (s|e) (\d+) (\d+) (\d+) (\d+)$/gm)].filter((m) => m[2] === '8')
  console.log(`CTQUEUE ${scenario} ${label} ${rep} starts=${q.filter((m) => m[1] === 's').length} max_running=${Math.max(0, ...q.map((m) => Number(m[3])))} max_pending=${Math.max(0, ...q.map((m) => Number(m[4])))}`)
  for (const [b, x] of [...rows].sort((a, c) => a[0] - c[0])) {
    const inb = q.filter((m) => Math.floor((Number(m[5]) - t0) / 200) === b)
    const recvn = [...recv.values()].filter((t) => Math.floor((t - t0) / 200) === b).length
    console.log(`CTKIND ${scenario} ${label} ${rep} ${b * 200} recv=${recvn} q_start=${inb.filter((m) => m[1] === 's').length} q_end=${inb.filter((m) => m[1] === 'e').length} q_pend=${inb.length ? inb.at(-1)[4] : '-'} stmts ${top.map((k, i) => x.get(k[0]) ? `${i}:${x.get(k[0])}` : '').filter(Boolean).join(' ')}`)
  }
  console.log(`CTBATCH ${scenario} ${label} ${rep} ms_after_first_receive:rows ${batches.slice(0, 40).map((b) => `${Math.round(b[0] - t0)}:${b[1]}`).join(' ')}`)
}
const scenarios = (process.env.CONTENTS_SCENARIOS ?? 'recv_1to1 send_group').split(' ')
for (const scenario of scenarios) for (let rep = 0; rep < Number(reps); rep++) for (let i = 0; i < arms.length; i++) {
  const a = arms[(i + rep) % arms.length]
  const isNode = a === 'node', label = isNode ? 'node' : a.slice(0, a.indexOf(':'))
  if (spawnSync(NODE, [`${ROOT}/harness/resetdb.mjs`, store], { stdio: 'inherit' }).status !== 0) process.exit(3)
  if (DELAY) for (const q of ['SET GLOBAL general_log=0', "SET GLOBAL log_output='TABLE'", 'TRUNCATE mysql.general_log', 'SET GLOBAL general_log=1']) await conn.query(q)
  const before = await status()
  const cmd = isNode ? [NODE, '--import', 'tsx', `packages/fake-server/bench-messaging-${store}/messaging.bench.ts`] : [a.slice(a.indexOf(':') + 1)]
  let errs = ''
  const code = await new Promise((end) => {
    const p = spawn(cmd[0], cmd.slice(1), { cwd: TREE, env: { ...process.env, ZAPO_BENCH_STORE: store, ZAPO_BENCH_JSON: '1', ZAPO_BENCH_SCENARIOS: scenario }, stdio: ['ignore', 'ignore', 'pipe'] })
    p.stderr.on('data', (d) => { errs = DELAY ? errs + d : (errs + d).slice(-4000) })
    const timer = setTimeout(() => p.kill('SIGKILL'), 600000)
    p.on('close', (c) => { clearTimeout(timer); end(c) })
  })
  const after = await status()
  if (DELAY) { await conn.query('SET GLOBAL general_log=0'); await delays(scenario, label, rep, errs) }
  const tables = await dump()
  writeFileSync(`${OUT}/${scenario}.${label}.${rep}.json.gz`, gzipSync(JSON.stringify(tables)))
  runs.push({ scenario, label, rep, code, tables })
  console.log(`CT ${scenario} ${label} ${rep} exit=${code} ${VARS.map((v) => `${v}=${after[v] - before[v]}`).join(' ')} | ${Object.entries(tables).map(([n, x]) => `${n}=${x.rows.length}`).join(' ')}`)
  if (code !== 0) console.log(`CTERR ${scenario} ${label} ${rep} ${errs.slice(-600).replace(/\n/g, ' / ')}`)
}
const multidiff = (a, b) => { const n = new Map(); for (const v of a) n.set(v, (n.get(v) ?? 0) + 1); const only = []; for (const v of b) { const k = n.get(v) ?? 0; if (k) n.set(v, k - 1); else only.push(v) } const lost = []; for (const [v, k] of n) for (let i = 0; i < k; i++) lost.push(v); return { lost, extra: only } }
for (const scenario of scenarios) {
  const of = runs.filter((r) => r.scenario === scenario)
  const node = of.filter((r) => r.label === 'node'), others = of.filter((r) => r.label !== 'node')
  const names = [...new Set(of.flatMap((r) => Object.keys(r.tables)))].sort()
  let bad = 0
  for (const t of names) {
    const get = (r) => r.tables[t] ?? { cols: [], rows: [], texts: [] }
    const counts = (l) => l.map((r) => get(r).rows.length).join('/')
    const cols = get(node[0]).cols.length ? get(node[0]).cols : get(others[0]).cols
    const colv = (r, c) => { const j = get(r).cols.indexOf(c); return get(r).rows.map((x) => x[j]).sort() }
    const volatile = cols.filter((c) => new Set(node.map((r) => sha(colv(r, c)))).size > 1)
    const stable = cols.filter((c) => !volatile.includes(c))
    const rowv = (r) => { const js = stable.map((c) => get(r).cols.indexOf(c)); return get(r).rows.map((x) => js.map((j) => x[j]).join('|')).sort() }
    const rowStable = new Set(node.map((r) => sha(rowv(r)))).size === 1
    console.log(`CTTAB ${scenario} ${t} rows node=${counts(node)} compiled=${others.map((r) => `${r.label}:${get(r).rows.length}`).join(',')} stable=[${stable.join(',')}] volatile=[${volatile.join(',')}] rows_over_stable_same_across_node=${rowStable}`)
    const nodeCounts = new Set(node.map((r) => get(r).rows.length))
    for (const r of others) {
      const say = (what, d) => { bad++; console.log(`CTDIFF ${scenario} ${t} ${r.label}.${r.rep} ${what} only_node=${d.lost.length} only_compiled=${d.extra.length} e.g. node:${(d.lost[0] ?? '-').slice(0, 120)} compiled:${(d.extra[0] ?? '-').slice(0, 120)}`) }
      if (!nodeCounts.has(get(r).rows.length)) { bad++; console.log(`CTDIFF ${scenario} ${t} ${r.label}.${r.rep} count ${get(r).rows.length} node=${[...nodeCounts].join('/')}`) }
      for (const c of stable) { if (sha(colv(r, c)) !== sha(colv(node[0], c))) say(`column ${c}`, multidiff(colv(node[0], c), colv(r, c))) }
      if (rowStable && sha(rowv(r)) !== sha(rowv(node[0]))) say('rows', multidiff(rowv(node[0]), rowv(r)))
      for (const c of volatile) {
        const shape = (x) => { const v = colv(x, c); return `null=${v.filter((y) => y === 'N').length} distinct=${new Set(v).size} len=${Math.min(...v.map((y) => y.length))}..${Math.max(...v.map((y) => y.length))}` }
        if (r.rep === 0) console.log(`CTVOL ${scenario} ${t}.${c} node ${shape(node[0])} | ${r.label} ${shape(r)}`)
      }
      const d = multidiff(get(node[0]).texts, get(r).texts)
      if (d.lost.length || d.extra.length) say('texts', d)
    }
    if (get(node[0]).texts.length) console.log(`CTTXT ${scenario} ${t} distinct message texts node=${node.map((r) => get(r).texts.length).join('/')} compiled=${others.map((r) => get(r).texts.length).join('/')}`)
  }
  console.log(`CTVERDICT ${scenario} runs node=${node.length} compiled=${others.length} differences=${bad}`)
}
await conn.end()
