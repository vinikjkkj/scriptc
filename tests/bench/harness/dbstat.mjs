// dbstat.mjs (LAB): server-side counters of the store around the paced window, so that arms are compared on equal statements and rows
import { createRequire } from 'node:module'
const req = createRequire(process.env.ZB_APP + '/package.json')
export async function dbOpen(store) {
  if (store === 'mysql') {
    const m = req('mysql2/promise')
    const c = await m.createConnection({ host: process.env.ZAPO_TEST_MYSQL_HOST ?? '127.0.0.1', port: Number(process.env.ZAPO_TEST_MYSQL_PORT ?? 33417), user: 'root', password: process.env.ZAPO_TEST_MYSQL_PASSWORD ?? '' })
    return {
      async stats() {
        const [rows] = await c.query("SHOW GLOBAL STATUS WHERE Variable_name REGEXP '^(Com_(select|insert|update|delete|replace|begin|commit|rollback|set_option|ping|stmt_.*)|Questions|Connections|Bytes_(received|sent)|Innodb_rows_.*)$'")
        return Object.fromEntries(rows.map((x) => [x.Variable_name, Number(x.Value)]))
      },
      async rows() {
        const [t] = await c.query("SELECT table_name AS t FROM information_schema.tables WHERE table_schema = 'zapo_test' ORDER BY table_name")
        const out = {}
        for (const { t: name } of t) { const [r] = await c.query(`SELECT COUNT(*) AS n FROM zapo_test.\`${name}\``); if (Number(r[0].n)) out[name] = Number(r[0].n) }
        return out
      },
      close: () => c.end()
    }
  }
  if (store === 'redis') {
    const { Redis } = req('ioredis')
    const r = new Redis({ host: process.env.ZAPO_TEST_REDIS_HOST ?? '127.0.0.1', port: Number(process.env.ZAPO_TEST_REDIS_PORT ?? 16379) })
    return {
      async stats() {
        const out = {}
        for (const l of (await r.info('commandstats')).split('\n')) { const m = l.match(/^cmdstat_([^:]+):calls=(\d+)/); if (m) out[m[1]] = Number(m[2]) }
        for (const l of (await r.info('stats')).split('\n')) { const m = l.match(/^(total_net_input_bytes|total_net_output_bytes|total_connections_received|total_reads_processed):(\d+)/); if (m) out[m[1]] = Number(m[2]) }
        return out
      },
      async rows() { return { keys: await r.dbsize() } },
      close: () => r.quit()
    }
  }
  if (store === 'postgres') {
    const pg = req('pg')
    const c = new pg.Client({ host: process.env.ZAPO_TEST_PG_HOST ?? '127.0.0.1', port: Number(process.env.ZAPO_TEST_PG_PORT ?? 5432), user: 'postgres', password: process.env.ZAPO_TEST_PG_PASSWORD ?? 'x', database: 'zapo_test' })
    await c.connect()
    return {
      async stats() {
        const r = await c.query("SELECT pg_stat_clear_snapshot(), xact_commit, xact_rollback, tup_inserted, tup_updated, tup_deleted FROM pg_stat_database WHERE datname = 'zapo_test'")
        const { pg_stat_clear_snapshot: _, ...x } = r.rows[0]
        return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, Number(v)]))
      },
      async rows() {
        const out = {}
        for (const { t } of (await c.query("SELECT tablename AS t FROM pg_tables WHERE schemaname = 'public' ORDER BY 1")).rows) { const n = Number((await c.query(`SELECT COUNT(*) AS n FROM "${t}"`)).rows[0].n); if (n) out[t] = n }
        return out
      },
      close: () => c.end()
    }
  }
  if (store === 'sqlite') {
    const path = `${process.env.BENCH_WORK}/arm.sqlite`
    return {
      async stats() { return {} },
      async rows() {
        const S = req('better-sqlite3'), c = new S(path, { readonly: true }), out = {}
        for (const { t } of c.prepare("SELECT name AS t FROM sqlite_master WHERE type = 'table' ORDER BY 1").all()) { const n = c.prepare(`SELECT COUNT(*) AS n FROM "${t}"`).get().n; if (n) out[t] = n }
        c.close()
        return out
      },
      close() {}
    }
  }
  return null
}
