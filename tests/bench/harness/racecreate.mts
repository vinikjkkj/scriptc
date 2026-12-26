/* racecreate.mts <label> <db> <exe> [args...] (LAB): POST /sessions/create?id=X followed at once by POST /sessions/remove?id=X, many times with fresh ids,
 * against the unchanged REST app and the fake server. Times come from outside: this client's send/receive and the MySQL server's general log (arrival of
 * every statement, microseconds) and slow log with long_query_time=0 (each statement's server time). Says how often remove overtook the credential load
 * (auth_credentials 0 in remove's answer) and, for those cases, when each statement arrived and how long the server took. */
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { createWriteStream, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const [label, db, exe, ...exeArgs] = process.argv.slice(2)
const OUT = join(process.env.RR_OUT!, label)
mkdirSync(OUT, { recursive: true })
const FS = resolve(process.env.ZAPO_FAKE_SERVER!)
const { FakeWaServer } = await import(pathToFileURL(join(FS, 'src', 'api/FakeWaServer')).href)
const { bytesToHex } = await import(pathToFileURL(join(FS, 'src', 'transport/util')).href)
const mysql = createRequire(process.env.ZB_APP + '/package.json')('mysql2/promise')
const N = Number(process.env.RACE_N ?? 500)
const PORT = 18800
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const now = () => (performance.timeOrigin + performance.now()) / 1000 // seconds, the clock the server logs (same machine)

const admin = await mysql.createConnection({ host: '127.0.0.1', port: Number(process.env.RR_DBPORT ?? 3306), user: 'root', password: process.env.ZAPO_TEST_MYSQL_PASSWORD ?? '' })
for (const q of ['SET GLOBAL general_log=0', 'SET GLOBAL slow_query_log=0', `DROP DATABASE IF EXISTS ${db}`, `CREATE DATABASE ${db}`,
  "SET GLOBAL log_output='TABLE'", 'TRUNCATE mysql.general_log', 'TRUNCATE mysql.slow_log', 'SET GLOBAL long_query_time=0', 'SET GLOBAL general_log=1', 'SET GLOBAL slow_query_log=1']) await admin.query(q)

const server = await FakeWaServer.start({ host: '127.0.0.1', port: 0, path: '/ws/chat' })
const env: NodeJS.ProcessEnv = { ...process.env, ZAPO_REST_HOST: '127.0.0.1', ZAPO_REST_PORT: String(PORT), ZAPO_SESSION: 'drive', ZAPO_AUTOCONNECT: '1',
  ZAPO_REST_ALLOW_SHUTDOWN: '1', ZAPO_MYSQL_PORT: process.env.RR_DBPORT ?? '3306', ZAPO_MYSQL_DATABASE: db,
  ZAPO_WS_URL: server.url, ZAPO_WS_CA_PUB: bytesToHex(server.noiseRootCa.publicKey), ZAPO_WS_CA_SERIAL: String(server.noiseRootCa.serial) }
const app = spawn(exe, exeArgs, { cwd: process.env.RR_APPDIR ?? OUT, env, stdio: ['ignore', 'pipe', 'pipe'] })
const log = createWriteStream(join(OUT, 'app.log'))
// PROBE (lab/cpucore): sample the app and record its epoll calls on the wall clock the server logs
// uprobes on the collector's two entries (compiled arm only) and every switch of the app off the CPU, with stacks
const extra: string[] = []
const SYS = process.env.PROBE === 'sys' // syscalls only, both arms, no sampling
const CPU = process.env.PROBE === 'cpu' // on-CPU stacks only, both arms
// whole-process samples (steady) or syscalls (count) over each mode's cases after RACE_SKIP, both arms
const STEADY = process.env.PROBE === 'steady', COUNT = process.env.PROBE === 'count'
if (process.env.PROBE && !SYS && !CPU && !STEADY && !COUNT && !label.startsWith('node')) {
  const { spawnSync } = await import('node:child_process')
  for (const f of ['scr_collect_cycles', 'scr_collect_cycles_idle']) for (const spec of [f, f + '%return']) {
    const r = spawnSync('sudo', ['perf', 'probe', '-x', exe, '-a', spec], { encoding: 'utf8' })
    for (const m of String(r.stdout + r.stderr).matchAll(/^\s+(probe_\w+:\w+)/gm)) extra.push('-e', m[1])
    if (r.status !== 0) console.log('PROBE uprobe failed', spec, String(r.stderr).slice(0, 300))
  }
}
const PERF = CPU ? spawn('sudo', ['perf', 'record', '-k', 'CLOCK_MONOTONIC', '-F', '20000', '-g', '-m', '32M', '-e', 'cpu-clock', '-o', join(OUT, 'perf.data'), '-p', String(app.pid)], { stdio: ['ignore', 'inherit', 'inherit'] })
  : SYS ? spawn('sudo', ['perf', 'record', '-k', 'CLOCK_MONOTONIC', '-m', '16M', '-e', 'raw_syscalls:sys_enter', '-o', join(OUT, 'perf.data'), '-p', String(app.pid)], { stdio: ['ignore', 'inherit', 'inherit'] })
  : process.env.PROBE && !STEADY && !COUNT ? spawn('sudo', ['perf', 'record', '-k', 'CLOCK_MONOTONIC', '-F', '999', '-g', '-m', '16M', '-e', 'cpu-clock', '-e', 'syscalls:sys_enter_epoll_wait', '-e', 'syscalls:sys_exit_epoll_wait',
  '-e', 'syscalls:sys_enter_epoll_pwait', '-e', 'syscalls:sys_exit_epoll_pwait', '-e', 'sched:sched_switch', ...extra, '-o', join(OUT, 'perf.data'), '-p', String(app.pid)], { stdio: ['ignore', 'inherit', 'inherit'] }) : null
app.stdout.on('data', (d) => log.write(d)); app.stderr.on('data', (d) => log.write(d))

function cpuMs() {
  const f = readFileSync(`/proc/${app.pid}/stat`, 'utf8')
  const v = f.slice(f.lastIndexOf(')') + 2).split(' ')
  return (Number(v[11]) + Number(v[12])) * 10 // clock ticks of 1/100 s
}

function userSys(): [number, number] {
  const f = readFileSync(`/proc/${app.pid}/stat`, 'utf8')
  const v = f.slice(f.lastIndexOf(')') + 2).split(' ')
  return [Number(v[11]) * 10, Number(v[12]) * 10]
}
function threads() {
  const m = new Map<string, [number, number, string]>()
  for (const tid of readdirSync(`/proc/${app.pid}/task`)) {
    try {
      const f = readFileSync(`/proc/${app.pid}/task/${tid}/stat`, 'utf8')
      const v = f.slice(f.lastIndexOf(')') + 2).split(' ')
      m.set(tid, [Number(v[11]) * 10, Number(v[12]) * 10, f.slice(f.indexOf('(') + 1, f.lastIndexOf(')'))])
    } catch {}
  }
  return m
}
const windows: { mode: string; from: number; to: number; cases: number }[] = []

async function call(method: string, path: string) {
  const sent = now()
  const r = await fetch(`http://127.0.0.1:${PORT}${path}`, { method })
  const body = await r.text()
  return { sent, got: now(), status: r.status, body }
}
for (let i = 0; ; i++) {
  try { if ((await call('GET', '/health')).status === 200) break } catch {}
  if (i > 600) { console.log(label, 'app never answered /health'); process.exit(1) }
  await sleep(100)
}
await sleep(3000)

type Case = { id: string; mode: string; create: any; remove: any; creds: number | null }
const cases: Case[] = []
// RACE_GAP_MS=<mean> adds the same two modes paced: each create after a random (exponential) gap of that mean, the same gaps in every arm
const GAP = Number(process.env.RACE_GAP_MS ?? 0)
const MODES: [string, string, number][] = [['bare', 'b', 0], ['withget', 'w', 0], ...(GAP > 0 ? [['paced-bare', 'q', GAP], ['paced-withget', 'r', GAP]] as [string, string, number][] : [])]
let seed = 12345
const uniform = () => ((seed = (seed * 48271) % 2147483647) / 2147483647)
for (const [mode, tag, gap] of MODES) {
  // RACE_SKIP=<n> (lab): the app's own CPU (utime + stime of every thread, /proc/<pid>/stat) per case after the first n of the
  // mode, with a pause at the end so work left to idle time is counted
  const SKIP = Number(process.env.RACE_SKIP ?? 0)
  let cpu0 = 0, wall0 = 0
  let us0: [number, number] = [0, 0], th0 = new Map<string, [number, number, string]>(), perf: ReturnType<typeof spawn> | null = null
  const trend: string[] = []
  let mark = cpuMs()
  for (let i = 0; i < N; i++) {
    const id = `${tag}${i}x`
    if (i > 0 && i % 250 === 0) { const c = cpuMs(); trend.push(((c - mark) / 250).toFixed(2)); mark = c }
    if (SKIP > 0 && i === SKIP) {
      await sleep(500)
      if (STEADY || COUNT) {
        perf = spawn('sudo', ['perf', 'record', '-k', 'CLOCK_MONOTONIC', ...(STEADY ? ['-F', '4000', '-g', '-m', '64M', '-e', 'cpu-clock'] : ['-m', '64M', '-e', 'raw_syscalls:sys_enter']), '-o', join(OUT, `perf-${mode}.data`), '-p', String(app.pid)], { stdio: ['ignore', 'inherit', 'inherit'] })
        await sleep(1000)
      }
      cpu0 = cpuMs(); us0 = userSys(); th0 = threads(); wall0 = now()
    }
    if (gap > 0) await sleep(-gap * Math.log(uniform()))
    const create = await call('POST', `/sessions/create?id=${id}`)
    if (mode.endsWith('withget')) await call('GET', '/sessions')
    const remove = await call('POST', `/sessions/remove?id=${id}`)
    const m = /"auth_credentials":(\d+)/.exec(remove.body)
    cases.push({ id, mode, create, remove, creds: m ? Number(m[1]) : null })
    await call('POST', `/sessions/remove?id=${id}&purge=1`) // keeps the tables small; "no such session" when nothing was saved
  }
  console.log(`CPUTREND ${label} ${mode} cpu_ms_per_case_by_250 ${trend.join(' ')}`)
  if (SKIP > 0 && N > SKIP) {
    const wall = now() - wall0
    await sleep(500)
    windows.push({ mode, from: wall0, to: now(), cases: N - SKIP })
    const us1 = userSys(), th1 = threads(), per = (ms: number) => (ms / (N - SKIP)).toFixed(3)
    const rows = [...th1].map(([tid, v]) => ({ tid, name: v[2], user: v[0] - (th0.get(tid)?.[0] ?? 0), sys: v[1] - (th0.get(tid)?.[1] ?? 0) })).filter((t) => t.user + t.sys > 0).sort((a, b) => b.user + b.sys - a.user - a.sys)
    console.log(`CPUSPLIT ${label} ${mode} user_ms_per_case=${per(us1[0] - us0[0])} sys_ms_per_case=${per(us1[1] - us0[1])} threads=${th1.size} | ${rows.slice(0, 12).map((t) => `${Number(t.tid) === app.pid ? 'main' : t.name} u=${per(t.user)} s=${per(t.sys)}`).join(', ')}`)
    if (perf) { spawn('sudo', ['pkill', '-INT', '-f', `perf record .*perf-${mode}.data`]); for (let k = 0; k < 300 && perf.exitCode === null; k++) await sleep(100) }
    console.log(`CPUCASE ${label} ${mode} cases=${N - SKIP} cpu_ms_per_case=${((cpuMs() - cpu0) / (N - SKIP)).toFixed(4)} wall_ms_per_case=${((wall * 1000) / (N - SKIP)).toFixed(4)}`)
  }
}
await sleep(1000)
if (STEADY || COUNT) for (const w of windows) {
  const { execSync } = await import('node:child_process')
  const data = join(OUT, `perf-${w.mode}.data`), txt = join(OUT, `perf-${w.mode}.txt`)
  execSync(`sudo perf script -i ${data} -F ${STEADY ? 'tid,time,ip,sym,dso' : 'tid,time,event,trace'} > ${txt}`, { maxBuffer: 1 << 28 })
  console.log(execSync(`python3 ${join(import.meta.dirname, 'steady.py')} ${process.env.PROBE} ${txt} ${app.pid} ${w.cases} ${label} ${w.mode} ${join(OUT, `folded-${w.mode}.txt`)}`, { maxBuffer: 1 << 28 }).toString())
  execSync(`sudo rm -f ${data} ${txt}`)
}
await admin.query('SET GLOBAL general_log=0'); await admin.query('SET GLOBAL slow_query_log=0')
if (PERF) { spawn('sudo', ['pkill', '-INT', '-f', 'perf record -k CLOCK_MONOTONIC']); for (let i = 0; i < 100 && PERF.exitCode === null; i++) await sleep(100) }
try { await call('POST', '/s/drive/shutdown') } catch {}
await sleep(1500); if (app.exitCode === null) app.kill('SIGTERM')

const [gen] = await admin.query("SELECT UNIX_TIMESTAMP(event_time) AS t, thread_id, command_type AS c, CONVERT(argument USING utf8mb4) AS q FROM mysql.general_log WHERE command_type IN ('Query','Execute','Prepare','Connect','Quit') ORDER BY event_time")
const [slow] = await admin.query('SELECT thread_id, TIME_TO_SEC(query_time) AS d, CAST(sql_text AS CHAR CHARACTER SET utf8mb4) AS q FROM mysql.slow_log ORDER BY start_time')
// the server time of a logged statement: the slow log's rows of one thread are in the order of the general log's
const dur = new Map<string, number[]>()
for (const r of slow as any[]) { const k = r.thread_id + '|' + String(r.q ?? '').slice(0, 200); if (!dur.has(k)) dur.set(k, []); dur.get(k)!.push(Number(r.d)) }
const rows = (gen as any[]).map((r) => ({ t: Number(r.t), th: r.thread_id, c: r.c, q: String(r.q ?? '').replace(/\s+/g, ' '), d: r.c === 'Prepare' || r.c === 'Connect' ? undefined : dur.get(r.thread_id + '|' + String(r.q ?? '').slice(0, 200))?.shift() }))
console.log(`RACE|${label}|general_log rows ${rows.length}, slow_log rows ${(slow as any[]).length}, statements with a server time ${rows.filter((r) => r.d !== undefined).length}`)

// wall clock minus CLOCK_MONOTONIC, to place the runtime's CYCPASS lines (app.log) among the cases
writeFileSync(join(OUT, 'shift.json'), JSON.stringify(Date.now() / 1000 - Number(process.hrtime.bigint()) / 1e9))
// statements the server received in each mode's steady window, per case, by text with the literals blanked
for (const w of windows) {
  const by = new Map<string, number>()
  let total = 0
  for (const r of rows) {
    if (r.t < w.from || r.t > w.to) continue
    total++
    const k = `${r.c} ${r.q.replace(/'[^']*'/g, '?').replace(/\d+/g, 'N').slice(0, 100)}`
    by.set(k, (by.get(k) ?? 0) + 1)
  }
  console.log(`STMT ${label} ${w.mode} total_per_case=${(total / w.cases).toFixed(2)} distinct=${by.size}`)
  for (const [k, n] of [...by].sort((a, b) => b[1] - a[1]).slice(0, 60)) console.log(`STMT ${label} ${w.mode} ${(n / w.cases).toFixed(3)} ${k}`)
}
const isLoad = (q: string) => q.startsWith('SELECT noise_pub_key')
const pct = (v: number[], p: number) => v.length ? (v.sort((a, b) => a - b)[Math.min(v.length - 1, Math.floor(p * v.length))] * 1000).toFixed(2) : '-'
let lo = 0
const report: string[] = []
for (const [mode] of MODES) {
  const of = cases.filter((c) => c.mode === mode)
  const overtaken = of.filter((c) => c.creds === 0)
  const toLoad: number[] = [], toRemove: number[] = [], toLoadBad: number[] = []
  let shown = 0
  for (const c of of) {
    while (lo < rows.length && rows[lo].t < c.create.sent - 0.002) lo++
    const win: typeof rows = []
    for (let j = lo; j < rows.length && rows[j].t <= c.remove.got + 0.5; j++) win.push(rows[j])
    const load = win.find((r) => r.c === 'Execute' && isLoad(r.q) && r.q.includes(`'${c.id}'`))
    if (load) (c.creds === 0 ? toLoadBad : toLoad).push(load.t - c.create.sent)
    ;(c as any).loadAt = load?.t ?? null
    ;(c as any).stmts = win.filter((r) => r.t >= c.create.sent && r.t <= (load ? load.t : c.remove.got)).map((r) => [+((r.t - c.create.sent) * 1000).toFixed(3), r.th, r.c[0], r.d === undefined ? null : +(r.d * 1000).toFixed(3), r.q.slice(0, 40)])
    toRemove.push(c.remove.sent - c.create.sent)
    if (c.creds === 0 && shown < 4) {
      shown++
      const at = (t: number) => ((t - c.create.sent) * 1000).toFixed(2)
      report.push(`RACECASE|${label}|${mode}|${c.id}|create sent 0, answered ${at(c.create.got)}, remove sent ${at(c.remove.sent)}, answered ${at(c.remove.got)} (ms); load SELECT ${load ? 'arrived ' + at(load.t) : 'never arrived in the window'}`)
      let prev = new Map<number, number>()
      for (const r of win.filter((r) => r.t >= c.create.sent && r.t <= (load ? load.t : c.remove.got) + 0.01).slice(0, 140)) {
        const before = prev.get(r.th)
        report.push(`RACEQ|${at(r.t)}|th ${r.th}|${r.c}|server ${r.d === undefined ? '-' : (r.d * 1000).toFixed(2)}|since this thread's last done ${before === undefined ? '-' : ((r.t - before) * 1000).toFixed(2)}|${r.q.slice(0, 110)}`)
        prev.set(r.th, r.t + (r.d ?? 0))
      }
    }
  }
  console.log(`RACE|${label}|${mode}|cases ${of.length}|remove overtook load ${overtaken.length}|no answer ${of.filter((c) => c.creds === null).length}|create->load SELECT arrival ms, others p50 ${pct(toLoad, 0.5)} p99 ${pct(toLoad, 0.99)} max ${pct(toLoad, 1)}; overtaken p50 ${pct(toLoadBad, 0.5)} max ${pct(toLoadBad, 1)}|create->remove sent p50 ${pct(toRemove, 0.5)}`)
}
for (const l of report) console.log(l)
writeFileSync(join(OUT, 'cases.json'), JSON.stringify(cases.map((c) => ({ id: c.id, creds: c.creds, createSent: c.create.sent, removeSent: c.remove.sent, removeGot: c.remove.got, createGot: c.create.got, mode: c.mode, loadAt: (c as any).loadAt, stmts: (c as any).stmts }))))
if (PERF) {
  const { execSync } = await import('node:child_process')
  execSync(`sudo perf script -i ${join(OUT, 'perf.data')} -F ${SYS ? 'tid,time,event,trace' : CPU ? 'tid,time,ip,sym,dso' : 'comm,tid,time,event,trace,ip,sym'} > ${join(OUT, 'perf.txt')}`, { maxBuffer: 1 << 28 })
  console.log(`PROBE|${label}`); console.log(execSync(`python3 ${join(import.meta.dirname, SYS ? 'syscount.py' : CPU ? 'cpuwin.py' : 'probe.py')} ${join(OUT, 'perf.txt')} ${app.pid} ${join(OUT, 'cases.json')} ${Date.now() / 1000 - Number(process.hrtime.bigint()) / 1e9}`, { maxBuffer: 1 << 28 }).toString())
  execSync(`sudo rm -f ${join(OUT, 'perf.data')} ${join(OUT, 'perf.txt')}`)
}
await server.stop(); log.end(); await admin.end()
process.exit(0)
