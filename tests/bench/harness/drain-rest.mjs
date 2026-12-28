// drain-rest.mjs <bin> <out-dir> (LAB): the REST scenario with the app held connected after it: drain off | on (same binary), Node beside.
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { table } from './procstat.mjs'
const [bin, out] = process.argv.slice(2)
const W = process.env.BENCH_WORK, ROOT = process.env.BENCH_DIR, NODE = process.env.BENCH_NODE || 'node', TREE = process.env.TREE, REPS = Number(process.env.REPS || 2)
const APPDIR = `${W}/rest`
const mysql = createRequire(process.env.ZB_APP + '/package.json')('mysql2/promise')
mkdirSync(out, { recursive: true })
const runs = []
const order = []
for (let i = 0; i < REPS; i++) order.push(...(i % 2 ? ['on', 'off'] : ['off', 'on']))
order.push('node')
let k = 0
for (const a of order) {
  const db = `zapo_${a}${k++}`
  const c = await mysql.createConnection({ host: process.env.ZAPO_TEST_MYSQL_HOST, port: Number(process.env.ZAPO_TEST_MYSQL_PORT), user: 'root', password: process.env.ZAPO_TEST_MYSQL_PASSWORD ?? '' })
  await c.query(`DROP DATABASE IF EXISTS ${db}`); await c.query(`CREATE DATABASE ${db}`); await c.end()
  const run = `${out}/${a}.${k}`; mkdirSync(run, { recursive: true })
  const env = { ...process.env, RR_OUT: run, RR_APPDIR: APPDIR, RR_DBPORT: process.env.ZAPO_TEST_MYSQL_PORT, ZAPO_FAKE_SERVER: `${TREE}/packages/fake-server`,
    RR_HOLD: `${run}/hold.json`, RR_ARM: a, ...(a === 'on' ? { SCR_IDLE_DRAIN: '1', SCR_IDLE_DRAIN_STAT: '1' } : {}) }
  const cmd = a === 'node' ? [NODE, `${APPDIR}/zapo-rest-mysql.ts`] : [bin]
  const r = spawnSync(NODE, ['--import', 'tsx', `${ROOT}/rest/arm.mts`, 'arm', db, ...cmd], { cwd: TREE, env, maxBuffer: 1 << 28, timeout: 900e3 })
  console.log(r.stdout.toString().slice(-3000) + r.stderr.toString().slice(-1500))
  try { const h = JSON.parse(readFileSync(`${run}/hold.json`, 'utf8')); runs.push(h); console.log(`RUN ${JSON.stringify({ ...h, points: Object.fromEntries(Object.entries(h.points).map(([n, v]) => [n, [v.rss, v.hwm]])) })}`); for (const [n, v] of Object.entries(h.points)) console.log(`POINT ${n} rss=${v.rss} hwm=${v.hwm} ${v.maps} [${a}]`) } catch (e) { console.log(`no hold result [${a}]: ${e}`) }
}
const t = `### rest: drain off | on (same binary), Node beside\n\n${table(runs)}\n`
console.log(t); writeFileSync(`${out}/summary.md`, t); writeFileSync(`${out}/runs.json`, JSON.stringify(runs, null, 1))
