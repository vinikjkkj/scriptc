// stmt.mjs (LAB): prepared statements, parameters and rows of a window, read from MySQL's own counters over a connection of the harness.
export async function stmtSnap(c) {
  const [rows] = await c.query('SELECT SQL_TEXT AS q, SUM(COUNT_EXECUTE) AS n, SUM(SUM_ROWS_SENT) AS s, SUM(SUM_ROWS_AFFECTED) AS a FROM performance_schema.prepared_statements_instances GROUP BY SQL_TEXT')
  const [st] = await c.query("SHOW GLOBAL STATUS WHERE Variable_name IN ('Com_stmt_execute', 'Com_stmt_prepare', 'Questions', 'Bytes_received', 'Bytes_sent')")
  return { rows: Object.fromEntries(rows.map((x) => [String(x.q), [Number(x.n), Number(x.s), Number(x.a)]])), status: Object.fromEntries(st.map((x) => [x.Variable_name, Number(x.Value)])) }
}
export function stmtDiff(tag, a, b, msgs) {
  if (!a || !b || !msgs) return
  const per = []
  let n = 0, p = 0, s = 0, w = 0
  for (const [q, v] of Object.entries(b.rows)) {
    const o = a.rows[q] ?? [0, 0, 0], d = v.map((x, i) => x - o[i])
    if (d[0] <= 0) continue
    const marks = (q.match(/\?/g) ?? []).length
    n += d[0]; p += d[0] * marks; s += d[1]; w += d[2]
    per.push([d[0] / msgs, marks, d[1] / msgs, d[2] / msgs, q.replace(/\s+/g, ' ').slice(0, 110)])
  }
  const f = (x) => (x / msgs).toFixed(2)
  console.log(`STMT ${tag}: msgs=${msgs} executions=${f(n)} params=${f(p)} rows-sent=${f(s)} rows-affected=${f(w)} a message; ${Object.keys(b.status).map((k) => `${k}=${f(b.status[k] - a.status[k])}`).join(' ')}`)
  for (const x of per.sort((u, v) => v[0] - u[0])) console.log(`STMTQ ${tag}: ${x[0].toFixed(2)}/msg marks=${x[1]} sent=${x[2].toFixed(2)} affected=${x[3].toFixed(2)} ${x[4]}`)
}
