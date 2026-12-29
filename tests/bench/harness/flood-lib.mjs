// LAB (agentreq): what one arm's process and its database did over the drain, read from outside the app
import { readFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { spawn, spawnSync } from 'node:child_process'
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
export function sample(pid) {
  let ns = 0
  for (const t of readdirSync(`/proc/${pid}/task`)) { try { ns += Number(readFileSync(`/proc/${pid}/task/${t}/schedstat`, 'utf8').split(' ')[0]) } catch {} }
  const f = readFileSync(`/proc/${pid}/stat`, 'utf8'), a = f.slice(f.lastIndexOf(')') + 2).split(' ')
  const status = readFileSync(`/proc/${pid}/status`, 'utf8')
  return { at: Number(process.hrtime.bigint()) / 1e6, cpu: ns / 1e6, user: Number(a[11]) * 10, sys: Number(a[12]) * 10, minflt: Number(a[7]), majflt: Number(a[9]), hwm: Number(/^VmHWM:\s+(\d+)/m.exec(status)?.[1] ?? 0) }
}
export async function dbwatch(schema) {
  const mysql = createRequire(process.env.ZB_APP + '/package.json')('mysql2/promise')
  const c = await mysql.createConnection({ host: '127.0.0.1', port: 3306, user: 'root', password: '' })
  const num = async (sql) => Number((await c.query(sql))[0][0]?.v ?? 0)
  const execs = async () => Number((await c.query("SHOW GLOBAL STATUS LIKE 'Com_stmt_execute'"))[0][0]?.Value ?? 0)
  const deadlocks = () => num("SELECT COALESCE(SUM(SUM_ERROR_RAISED),0) AS v FROM performance_schema.events_errors_summary_global_by_error WHERE ERROR_NAME = 'ER_LOCK_DEADLOCK'")
  await c.query("UPDATE performance_schema.setup_consumers SET ENABLED='YES' WHERE NAME='events_statements_history_long'")
  const snaps = []
  let e0 = 0, d0 = 0
  return {
    async start() { await c.query('TRUNCATE performance_schema.events_statements_history_long'); e0 = await execs(); d0 = await deadlocks() },
    // the latest statements the server kept: how many ran at once, how long each took there, how long a connection sat between two
    async snap() {
      await c.query('TRUNCATE performance_schema.events_statements_history_long')
      await sleep(400)
      const [rows] = await c.query('SELECT THREAD_ID AS t, TIMER_START AS s, TIMER_END AS e FROM performance_schema.events_statements_history_long WHERE CURRENT_SCHEMA = ? AND TIMER_END IS NOT NULL ORDER BY TIMER_START', [schema])
      if (rows.length < 20) return
      const ev = []
      let busy = 0
      const gaps = [], last = new Map()
      for (const r of rows) {
        const s = Number(r.s) / 1e9, e = Number(r.e) / 1e9 // ms
        busy += e - s; ev.push([s, 1], [e, -1])
        if (last.has(r.t)) gaps.push(s - last.get(r.t))
        last.set(r.t, e)
      }
      ev.sort((a, b) => a[0] - b[0])
      let cur = 0, max = 0
      for (const [, d] of ev) { cur += d; if (cur > max) max = cur }
      const span = ev.at(-1)[0] - ev[0][0]
      gaps.sort((a, b) => a - b)
      snaps.push({ n: rows.length, perS: rows.length / span * 1000, inFlight: busy / span, maxInFlight: max, execMs: busy / rows.length, gapP50: gaps[gaps.length >> 1] ?? 0, conns: last.size })
    },
    async stop() {
      const m = (k) => snaps.length ? snaps.reduce((s, x) => s + x[k], 0) / snaps.length : 0
      const out = { execs: (await execs()) - e0, deadlocks: (await deadlocks()) - d0, snaps: snaps.length, stmtPerS: m('perS'), inFlight: m('inFlight'), maxInFlight: Math.max(0, ...snaps.map((x) => x.maxInFlight)), execMs: m('execMs'), gapP50Ms: m('gapP50'), conns: m('conns') }
      await c.end()
      return out
    }
  }
}
/* from 5 s into the flood to its end: rx() is the frames handled so far */
export async function measure({ pid, rx, ahead, srv, db, perfArm, out, secs, node }) {
  await sleep(5000)
  if (db) await db.start()
  let perf = null
  if (perfArm) perf = spawn('perf', ['record', '-e', 'task-clock', '-c', '250000', '--call-graph', node ? 'fp' : 'dwarf', '-o', `${out}.data`, '-p', String(pid)], { stdio: 'inherit' })
  let aheadSum = 0, aheadN = 0
  const at = setInterval(() => { aheadSum += ahead(); aheadN++ }, 100)
  const a = sample(pid), r0 = rx(), s0 = srv()
  for (let i = 0; i < 3; i++) { await sleep((secs - 8) * 1000 / 3); if (db) await db.snap() }
  const b = sample(pid), r1 = rx(), s1 = srv()
  clearInterval(at)
  if (perf) {
    perf.kill('SIGINT') // our own child
    if (perf.exitCode === null && perf.signalCode === null) await new Promise((res) => perf.on('exit', res))
    spawnSync('bash', ['-c', `perf script -i ${out}.data 2>/dev/null | gzip > ${out}.script.gz; rm ${out}.data`], { stdio: 'inherit' })
  }
  const d = db ? await db.stop() : null
  const wall = b.at - a.at, frames = r1 - r0
  return { frames, serverCore: (s1 - s0) / wall, aheadMean: aheadSum / aheadN, perS: frames / wall * 1000, cpuMsFrame: (b.cpu - a.cpu) / frames, core: (b.cpu - a.cpu) / wall, sysShare: (b.sys - a.sys) / Math.max(1, b.sys - a.sys + b.user - a.user), minfltPerS: (b.minflt - a.minflt) / wall * 1000, majflt: b.majflt - a.majflt, peakKb: b.hwm, ...(d ? { db: { ...d, stmtPerFrame: d.execs / frames } } : {}) }
}
// fixed work: the same frames in every arm, measured from the warm-th handled frame to the total-th; the store's counters around the same span
export async function measureFixed({ pid, read, warm, total, db, dead, perfArm, out, node }) {
  const wait = async (n) => { const t = Date.now(); for (;;) { const f = read(); if (f.rx >= n) return f; if (f.done || dead() || Date.now() - t > 150000) throw new Error(`only ${f.rx} of ${n} frames: ${f.err}`); await sleep(5) } }
  const f0 = await wait(warm)
  const a = sample(pid), s0 = db ? await db.stats() : null
  let perf = null
  if (perfArm) perf = spawn('perf', ['record', '-e', 'task-clock', '-c', '250000', '--call-graph', node ? 'fp' : 'dwarf', '-o', `${out}.data`, '-p', String(pid)], { stdio: 'inherit' })
  let aheadSum = 0, aheadN = 0
  const at = setInterval(() => { const f = read(); aheadSum += f.pushed - f.rx; aheadN++ }, 100)
  let f1, b
  try { f1 = await wait(total); b = sample(pid) } finally {
    clearInterval(at)
    if (perf) {
      perf.kill('SIGINT') // our own child
      if (perf.exitCode === null && perf.signalCode === null) await new Promise((res) => perf.on('exit', res))
      spawnSync('bash', ['-c', `perf script -i ${out}.data 2>/dev/null | gzip > ${out}.script.gz; rm ${out}.data`], { stdio: 'inherit' })
    }
  }
  await sleep(db ? 11000 : 0) // postgres flushes an idle connection's counters only after 10 s
  const s1 = db ? await db.stats() : null
  const wall = b.at - a.at, frames = f1.rx - f0.rx
  const per = {}
  if (s1) for (const k of Object.keys(s1)) if (s1[k] !== (s0[k] ?? 0)) per[k] = +((s1[k] - (s0[k] ?? 0)) / frames).toFixed(3)
  return { frames, serverCore: (f1.cpu - f0.cpu) / wall, aheadMean: aheadSum / Math.max(1, aheadN), perS: frames / wall * 1000, cpuMsFrame: (b.cpu - a.cpu) / frames, core: (b.cpu - a.cpu) / wall, minfltPerFrame: (b.minflt - a.minflt) / frames, peakKb: b.hwm, store: per }
}
