// lab/dynmysql: cover.mjs MESSAGES SCENARIO STORE label:binary (mysql). CALL COUNTS per function, both arms of one scenario on an empty database:
// Node under NODE_V8_COVERAGE (precise function counts), the compiled binary under callgrind (calls= edges, uploaded). CV lines: server statements
// per arm; NC lines: Node call count, function, file:line, for mysql2, the zapo store and denque/lru.
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
const ROOT = process.env.BENCH_DIR, NODE = process.env.BENCH_NODE || 'node', TREE = process.env.TREE, ART = process.env.ART
const [messages, scenario, store, arm] = process.argv.slice(2)
const mysql = createRequire(process.env.ZB_APP + '/package.json')('mysql2/promise')
const conn = await mysql.createConnection({ host: process.env.ZAPO_TEST_MYSQL_HOST ?? '127.0.0.1', port: Number(process.env.ZAPO_TEST_MYSQL_PORT ?? 3306), user: 'root', password: process.env.ZAPO_TEST_MYSQL_PASSWORD ?? '' })
const VARS = ['Com_stmt_execute', 'Com_stmt_prepare', 'Com_stmt_close', 'Com_commit', 'Questions', 'Bytes_received', 'Bytes_sent']
const status = async () => Object.fromEntries((await conn.query('SHOW GLOBAL STATUS WHERE Variable_name IN (?)', [VARS]))[0].map((r) => [r.Variable_name, Number(r.Value)]))
const env = { ...process.env, ZAPO_BENCH_STORE: store, ZAPO_BENCH_JSON: '1', ZAPO_BENCH_SCENARIOS: scenario, ZAPO_BENCH_MESSAGES: messages, ZAPO_BENCH_PREKEY_TIMEOUT_MS: '600000' }
const cov = `${process.env.BENCH_WORK}/cov`
mkdirSync(cov, { recursive: true })
const bin = arm.slice(arm.indexOf(':') + 1)
for (const [label, cmd, extra] of [
  ['node', [NODE, '--import', 'tsx', `packages/fake-server/bench-messaging-${store}/messaging.bench.ts`], { NODE_V8_COVERAGE: cov }],
  ['cand', ['valgrind', '--tool=callgrind', `--callgrind-out-file=${ART}/cover.callgrind.out`, bin], {}]
]) {
  if (spawnSync(NODE, [`${ROOT}/harness/resetdb.mjs`, store], { stdio: 'inherit' }).status !== 0) process.exit(3)
  const before = await status()
  const r = spawnSync(cmd[0], cmd.slice(1), { cwd: TREE, env: { ...env, ...extra }, stdio: ['ignore', 'ignore', 'pipe'], maxBuffer: 1 << 28, timeout: 3 * 3600e3 })
  const after = await status()
  console.log(`CV ${label} exit=${r.status} ${VARS.map((v) => `${v}=${after[v] - before[v]}`).join(' ')}`)
  if (r.status !== 0) console.log(String(r.stderr).slice(-800))
  for (const l of String(r.stderr).split('\n')) if (l.startsWith('INTCEN')) console.log(`${l} ${label}`)
}
const count = new Map()
for (const f of readdirSync(cov)) {
  for (const s of JSON.parse(readFileSync(`${cov}/${f}`, 'utf8')).result) {
    if (!/node_modules\/(mysql2|denque|lru\.min|lru-cache|sql-escaper|aws-ssl|named-placeholders)\/|store-mysql\//.test(s.url)) continue
    let src
    try { src = readFileSync(fileURLToPath(s.url), 'utf8') } catch { src = '' }
    for (const fn of s.functions) {
      const g = fn.ranges[0]
      if (!g.count) continue
      const key = `${fn.functionName || '(anonymous)'} ${s.url.replace(/.*(node_modules|packages)\//, '')}:${src.slice(0, g.startOffset).split('\n').length}`
      count.set(key, (count.get(key) ?? 0) + g.count)
    }
  }
}
for (const [k, n] of [...count].sort((a, b) => b[1] - a[1])) console.log(`NC ${n} ${k}`)
await conn.end()
