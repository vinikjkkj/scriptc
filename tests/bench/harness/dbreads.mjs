// dbreads.mjs <store>: rows the server read from the group's sender-key distribution table during the run that just ended (~ reloads x group size,
// see work.mjs). Asked from the server, so the timed process pays nothing. postgres and mysql only; other stores have no server-side count: "-".
import { createRequire } from 'node:module'
const req = createRequire(process.env.ZB_APP + '/package.json')
const store = process.argv[2]
let out = '-'
if (store === 'mysql') {
  const m = req('mysql2/promise')
  const c = await m.createConnection({ host: process.env.ZAPO_TEST_MYSQL_HOST ?? '127.0.0.1', port: Number(process.env.ZAPO_TEST_MYSQL_PORT ?? 33417), user: 'root', password: process.env.ZAPO_TEST_MYSQL_PASSWORD ?? '' })
  const [r] = await c.query("SELECT COALESCE(SUM(COUNT_FETCH),0) AS n FROM performance_schema.table_io_waits_summary_by_table WHERE OBJECT_SCHEMA='zapo_test' AND OBJECT_NAME LIKE '%sender\\_key\\_distribution'")
  out = String(r[0].n); await c.end()
} else if (store === 'postgres') {
  const pg = req('pg')
  const c = new pg.Client({ host: process.env.ZAPO_TEST_PG_HOST ?? '127.0.0.1', port: Number(process.env.ZAPO_TEST_PG_PORT ?? 33418), user: 'postgres', password: process.env.ZAPO_TEST_PG_PASSWORD ?? 'x', database: 'zapo_test' })
  await c.connect()
  const r = await c.query("SELECT COALESCE(SUM(seq_tup_read + COALESCE(idx_tup_fetch,0)),0) AS n FROM pg_stat_user_tables WHERE relname LIKE '%sender\\_key\\_distribution'")
  out = String(r.rows[0].n); await c.end()
}
console.log(out)
