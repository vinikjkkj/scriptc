// LAB (lab/z114-tables, never lands): tables.mjs <mysql|postgres> <database> <label> prints, per table, the row count and for
// pre-key tables how many are marked uploaded and the key id range, so two arms' final tables can be compared.
import { createRequire } from 'node:module'
const req = createRequire(process.env.ZB_APP + '/package.json')
const [kind, db, label] = process.argv.slice(2)
let q, end
if (kind === 'mysql') {
  const m = req('mysql2/promise')
  const port = Number(process.env.ZAPO_TEST_MYSQL_PORT ?? (process.env.SCTAB_PORT ?? 33417))
  const c = await m.createConnection({ host: process.env.ZAPO_TEST_MYSQL_HOST ?? '127.0.0.1', port, user: 'root', password: process.env.ZAPO_TEST_MYSQL_PASSWORD ?? '', database: db })
  q = async (s) => (await c.query(s))[0]; end = () => c.end()
} else {
  const pg = req('pg')
  const c = new pg.Client({ host: process.env.ZAPO_TEST_PG_HOST ?? '127.0.0.1', port: Number(process.env.ZAPO_TEST_PG_PORT ?? 33418), user: 'postgres', password: process.env.ZAPO_TEST_PG_PASSWORD ?? 'x', database: db })
  await c.connect(); q = async (s) => (await c.query(s)).rows; end = () => c.end()
}
const cols = await q(kind === 'mysql'
  ? `SELECT table_name AS t, column_name AS c FROM information_schema.columns WHERE table_schema = DATABASE() ORDER BY 1, 2`
  : `SELECT table_name AS t, column_name AS c FROM information_schema.columns WHERE table_schema = 'public' ORDER BY 1, 2`)
const tables = new Map()
for (const r of cols) tables.set(r.t ?? r.TABLE_NAME, [...(tables.get(r.t ?? r.TABLE_NAME) ?? []), r.c ?? r.COLUMN_NAME])
for (const [t, cs] of tables) {
  const parts = ['count(*) AS n']
  if (cs.includes('uploaded')) parts.push('sum(CASE WHEN uploaded THEN 1 ELSE 0 END) AS uploaded')
  if (cs.includes('key_id')) parts.push('min(key_id) AS lo', 'max(key_id) AS hi')
  const [r] = await q(`SELECT ${parts.join(', ')} FROM ${t}`)
  console.error(`SCTABLES ${label} ${t} ${Object.entries(r).map(([k, v]) => `${k}=${v}`).join(' ')}`)
}
await end()
