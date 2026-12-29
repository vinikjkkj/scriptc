/* dbm.mjs (LAB): what the app sent to mysql, read on the server. prepared_statements_instances gives each open statement of each connection with its text
 * and execution count: parameters = executions x placeholders. Needs performance_schema_max_sql_text_length above the longest statement. */
export async function dbmOpen(mysql) {
    const c = await mysql.createConnection({ host: process.env.ZAPO_TEST_MYSQL_HOST ?? '127.0.0.1', port: Number(process.env.ZAPO_TEST_MYSQL_PORT ?? 3306), user: 'root', password: process.env.ZAPO_TEST_MYSQL_PASSWORD ?? '' })
    const snap = async () => {
        const [st] = await c.query('SELECT OWNER_THREAD_ID AS t, STATEMENT_ID AS s, SQL_TEXT AS q, COUNT_EXECUTE AS n, SUM_ROWS_SENT AS r FROM performance_schema.prepared_statements_instances')
        const [g] = await c.query("SHOW GLOBAL STATUS WHERE Variable_name IN ('Bytes_received','Com_stmt_execute','Com_stmt_prepare')")
        return { st, g: Object.fromEntries(g.map((x) => [x.Variable_name, Number(x.Value)])) }
    }
    const diff = (a, b, msgs) => {
        const before = new Map(a.st.map((x) => [`${x.t}:${x.s}`, x]))
        let exec = 0, params = 0, rows = 0, maxLen = 0
        const per = {}, shapes = {}
        for (const x of b.st) {
            const q = String(x.q), marks = q.split('?').length - 1, was = before.get(`${x.t}:${x.s}`)
            const dn = Number(x.n) - Number(was?.n ?? 0)
            exec += dn; params += dn * marks; rows += Number(x.r) - Number(was?.r ?? 0); maxLen = Math.max(maxLen, q.length)
            per[x.t] = (per[x.t] ?? 0) + 1
            if (dn > 0) { const k = `${q.replace(/\s+/g, ' ').slice(0, 60)} [${marks}]`; shapes[k] = (shapes[k] ?? 0) + dn / msgs }
        }
        return { exec: exec / msgs, params: params / msgs, rows: rows / msgs, bytes: (b.g.Bytes_received - a.g.Bytes_received) / msgs, prepares: (b.g.Com_stmt_prepare - a.g.Com_stmt_prepare) / msgs,
            stmtsPerConn: Object.values(per).sort((u, v) => v - u), maxLen, shapes }
    }
    const tables = async (db) => {
        const [t] = await c.query('SELECT table_name AS t FROM information_schema.tables WHERE table_schema = ? ORDER BY table_name', [db])
        const out = {}
        for (const { t: name } of t) { const [r] = await c.query(`SELECT COUNT(*) AS n FROM \`${db}\`.\`${name}\``); if (Number(r[0].n)) out[name] = Number(r[0].n) }
        return out
    }
    return { snap, diff, tables, close: () => c.end() }
}
export const dbmLine = (arm, d, t) => `DBM ${arm}: exec=${d.exec.toFixed(2)} params=${d.params.toFixed(1)} bytes=${d.bytes.toFixed(0)} rows=${d.rows.toFixed(2)} prepares=${d.prepares.toFixed(3)} stmts-per-conn=${d.stmtsPerConn.join(',')} max-sql-len=${d.maxLen} tables=${JSON.stringify(t)}`
