// bl-run.mjs <out-dir> (LAB, backlogcore): 1:1 backlog drain of LAB_N frames on the memory store. Arms (env LAB_ARMS) run back to back on one machine.
// Samples the client's CPU (all threads) against the frames handled, so both runtimes are compared over the same frame indexes, and the tail after the last frame.
import { spawn, spawnSync } from 'node:child_process'
import { readFileSync, readdirSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'

const out = process.argv[2]
mkdirSync(out, { recursive: true })
const ROOT = process.env.BENCH_DIR, NODE = process.env.BENCH_NODE || 'node', TREE = process.env.TREE, WORK = process.env.BENCH_WORK
const N = Number(process.env.LAB_N), W = Number(process.env.LAB_BACKLOG), REP = Number(process.env.REP || 1)
const PA = Math.round(N * 0.2), PB = Math.round(N * 0.9)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const STORE = process.env.LAB_STORE || 'memory'
const arms = process.env.LAB_ARMS.split(',')
const order = arms

function sample(pid) {
  let ns = 0, threads = 0
  for (const t of readdirSync(`/proc/${pid}/task`)) { try { ns += Number(readFileSync(`/proc/${pid}/task/${t}/schedstat`, 'utf8').split(' ')[0]); threads++ } catch {} }
  const f = readFileSync(`/proc/${pid}/stat`, 'utf8'), a = f.slice(f.lastIndexOf(')') + 2).split(' ')
  const status = readFileSync(`/proc/${pid}/status`, 'utf8')
  return { at: Number(process.hrtime.bigint()) / 1e6, cpu: ns / 1e6, tick: (Number(a[11]) + Number(a[12])) * 10, sys: Number(a[12]) * 10, minflt: Number(a[7]), rss: Number(/^VmRSS:\s+(\d+)/m.exec(status)?.[1] ?? 0), hwm: Number(/^VmHWM:\s+(\d+)/m.exec(status)?.[1] ?? 0), threads }
}

// V8 precise coverage over the inspector: exact call counts of every function, reset at the first frame of the flood
async function inspector() {
  let url = null
  for (let i = 0; i < 600 && !url; i++) { try { url = (await (await fetch('http://127.0.0.1:9229/json/list')).json())[0].webSocketDebuggerUrl } catch { await sleep(100) } }
  if (!url) throw new Error('no inspector')
  const ws = new WebSocket(url)
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej })
  let id = 0
  const waiting = new Map()
  ws.onmessage = (e) => { const m = JSON.parse(e.data); const w = waiting.get(m.id); if (w) { waiting.delete(m.id); w(m) } }
  const call = (method, params) => new Promise((res) => { const i = ++id; waiting.set(i, (m) => res(m.result)); ws.send(JSON.stringify({ id: i, method, params })) })
  await call('Profiler.enable')
  await call('Profiler.startPreciseCoverage', { callCount: true, detailed: false })
  return { take: () => call('Profiler.takePreciseCoverage'), close: () => ws.close() }
}

let bad = 0
for (const arm of order) {
  if (spawnSync(NODE, [`${ROOT}/harness/resetdb.mjs`, STORE], { stdio: 'inherit' }).status !== 0) process.exit(3)
  const node = arm.startsWith('node'), cg = arm.endsWith('-cg'), cov = arm === 'node-cov', perfArm = arm.includes('perf'), gc = arm === 'node-gc', plant = arm.includes('plant')
  const flood = `${WORK}/flood-${arm}.txt`
  rmSync(flood, { force: true })
  const env = { ...process.env, ZAPO_BENCH_STORE: STORE, ZAPO_BENCH_JSON: '1', ZAPO_BENCH_VERBOSE: '1', ZAPO_BENCH_PREKEY_TIMEOUT_MS: '600000',
    LAB_CHAT: 'est', LAB_DIR: 'recv', LAB_IDLE_S: '0', LAB_AFTER_S: '0', LAB_WARM: '40', LAB_SETTLE_S: '5', LAB_WIN_S: '1800', LAB_GAP: '1800000', LAB_FLOOD_S: '1500', LAB_FLOOD_OUT: flood,
    LAB_FLOOD_N: String(N), LAB_TICK_MS: '50', LAB_START_DELAY_MS: '3000', ZAPO_BENCH_CONTACTS: '5', ZAPO_BENCH_SCENARIOS: 'send_1to1,recv_1to1',
    LAB_BUSY: plant && !arm.endsWith('plant0') ? '20000' : '0', BL_STAT: `${out}/stat.${arm}` }
  const gcLog = []
  let cmd, args
  const bench = `packages/fake-server/bench-messaging-${STORE}/messaging.bench.ts`
  if (node) {
    cmd = NODE
    args = ['--expose-gc', ...(perfArm ? ['--perf-basic-prof', '--interpreted-frames-native-stack'] : []), ...(cov ? ['--inspect=127.0.0.1:9229'] : []), ...(gc ? ['--trace-gc'] : []), '--import', 'tsx', bench]
  } else {
    const bin = process.env[`BIN_${arm.replace(/-cg$/, '')}`]
    if (cg) { cmd = 'valgrind'; args = ['--tool=callgrind', '--instr-atstart=no', '--trace-children=no', `--callgrind-out-file=${WORK}/cg.out`, bin] }
    else { cmd = bin; args = [] }
  }
  const p = spawn(cmd, args, { cwd: TREE, env, stdio: ['ignore', 'pipe', 'pipe'] })
  let exited = null, tail = '', errs = 0, flooding = false, said = 0
  p.on('exit', (c, s) => { exited = c ?? s })
  const line = (l) => {
    if (/^\[\d+:0x[0-9a-f]+\]\s+\d+ ms:/.test(l)) { if (flooding) gcLog.push(l); return }
    tail = (tail + l + '\n').slice(-2000)
    if (l.startsWith('scriptc callreuse') && said < 80) { said++; console.log(l.slice(0, 1500)) } // the audit's own lines
    if (/FLOOD|Error:|Error \[|^\s+at /.test(l) && errs < 25) { errs++; console.log('SEEN-LINE ' + l.slice(0, 400)) }
  }
  for (const s of [p.stdout, p.stderr]) { let part = ''; s.on('data', (d) => { const ls = (part + d).split('\n'); part = ls.pop(); ls.forEach(line) }) }
  let insp = null
  if (cov) insp = await inspector()
  const read = () => {
    let l = []
    try { l = readFileSync(flood, 'utf8').split('\n').filter((x) => x.startsWith('@@')) } catch {}
    const parse = (s) => { const v = s.split(' '); return { tag: v[0], rx: +v[1] || 0, pushed: +v[2] || 0, blocked: +v[3] || 0, srvCpu: +v[4] || 0, err: v[5] ?? '', tags: v[6] ? JSON.parse(v[6]) : {} } }
    const done = l.find((x) => x.startsWith('@@DONE')), late = l.find((x) => x.startsWith('@@LATE'))
    return { n: l.length, last: l.length ? parse(l.at(-1)) : null, done: done ? parse(done) : null, late: late ? parse(late) : null }
  }
  const tagv = `rep=${REP} backlog=${W} n=${N} arm=${arm}`
  let f = read()
  for (let i = 0; i < 24000 && !f.n && exited === null; i++) { await sleep(25); f = read() }
  if (!f.n) { console.log(`INVALID ${tagv} no flood, exit=${exited} tail=${tail.slice(-800).replace(/\n/g, ' | ')}`); if (exited === null) p.kill('SIGTERM'); bad++; continue }
  flooding = true
  if (cg) spawnSync('callgrind_control', ['-i', 'on', String(p.pid)], { stdio: 'inherit' })
  const counting = arm === 'ours-count'
  if (counting) process.kill(p.pid, 'SIGUSR2') // our own child: opens the count window
  if (insp) await insp.take()
  const start = sample(p.pid)
  const curve = [{ rx: 0, ...start }]
  let perf = null, perfA = null, perfB = null
  const data = `${WORK}/perf-${arm}.data`
  for (let i = 0; i < 80000 && exited === null; i++) {
    await sleep(25)
    f = read()
    const rx = f.last?.rx ?? 0
    if (rx > curve.at(-1).rx) curve.push({ rx, ...sample(p.pid) })
    if (perfArm && !perf && rx >= PA) {
      perf = spawn('perf', ['record', '-e', 'task-clock', '-c', '250000', '--call-graph', node ? 'fp' : 'dwarf', '-o', data, '-p', String(p.pid)], { stdio: 'inherit' })
      perfA = { rx, ...sample(p.pid) }
    }
    if (perf && !perfB && (rx >= PB || f.done)) { perfB = { rx, ...sample(p.pid) }; perf.kill('SIGINT') } // our own child
    if (f.done) break
  }
  const done = sample(p.pid)
  if (counting && exited === null) { process.kill(p.pid, 'SIGUSR2'); await sleep(3000) } // our own child: writes the table
  for (let i = 0; i < 600 && !f.late && exited === null; i++) { await sleep(25); f = read() }
  await sleep(3000)
  const after = exited === null ? sample(p.pid) : null
  if (insp) {
    const c = await insp.take()
    const rows = []
    for (const s of c.result) if (s.url.startsWith('file:') && !/node_modules\/(tsx|esbuild|get-tsconfig)\//.test(s.url)) for (const fn of s.functions) if (fn.ranges[0].count > 0) rows.push([fn.ranges[0].count, fn.functionName, s.url.replace(/^.*\/tree\//, '')])
    writeFileSync(`${out}/cov.json`, JSON.stringify(rows.sort((a, b) => b[0] - a[0])))
    insp.close()
  }
  if (cg) { spawnSync('callgrind_control', ['-i', 'off', String(p.pid)], { stdio: 'inherit' }); spawnSync('callgrind_control', ['-d', String(p.pid)], { stdio: 'inherit' }) }
  if (!node && exited === null) { p.kill('SIGUSR2'); await sleep(300) } // our own child writes its counters
  if (exited === null) p.kill('SIGTERM') // our own child
  for (let i = 0; i < 1200 && exited === null; i++) await sleep(100)
  // cpu at a frame index, interpolated on the samples
  const at = (rx, key) => { const i = curve.findIndex((s) => s.rx >= rx); if (i < 0) return NaN; if (i === 0) return curve[0][key]; const a = curve[i - 1], b = curve[i]; return a[key] + (b[key] - a[key]) * (rx - a.rx) / (b.rx - a.rx) }
  const d = f.done
  const ok = d !== null && !d.err && d.rx === N && d.pushed === N
  const r = { rep: REP, backlog: W, n: N, arm, ok, rx: d?.rx, pushed: d?.pushed, err: d?.err,
    usMid: (at(PB, 'cpu') - at(PA, 'cpu')) / (PB - PA) * 1000, usMidTick: (at(PB, 'tick') - at(PA, 'tick')) / (PB - PA) * 1000,
    usAll: (done.cpu - start.cpu) / N * 1000, usAllTick: (done.tick - start.tick) / N * 1000,
    tailMs: after ? after.cpu - done.cpu : null, tailTickMs: after ? after.tick - done.tick : null, tailStanzas: d && f.late ? Object.fromEntries(Object.entries(f.late.tags).map(([k, v]) => [k, v - (d.tags[k] ?? 0)]).filter((x) => x[1])) : null,
    wallMid: at(PB, 'at') - at(PA, 'at'), perS: (PB - PA) / (at(PB, 'at') - at(PA, 'at')) * 1000, core: (at(PB, 'cpu') - at(PA, 'cpu')) / (at(PB, 'at') - at(PA, 'at')),
    srvCore: d ? d.srvCpu / (done.at - start.at) : null, blocked: d ? d.blocked / (done.at - start.at) : null,
    minfltFrame: (done.minflt - start.minflt) / N, rssStart: start.rss, rssDone: done.rss, rssAfter: after?.rss, hwm: (after ?? done).hwm, threads: done.threads, stanzas: d?.tags,
    ...(perfArm && perfA && perfB ? { perf: { frames: perfB.rx - perfA.rx, cpuMs: perfB.cpu - perfA.cpu } } : {}) }
  if (gc) {
    let ms = 0, scav = 0, major = 0
    for (const l of gcLog) { const m = /(Scavenge|Mark-Compact|Mark-sweep|Minor Mark).*?\) -> .*?\) ([\d.]+) (?:\/ [\d.]+ )?ms/.exec(l); if (m) { ms += Number(m[2]); if (/Scavenge|Minor/.test(m[1])) scav++; else major++ } }
    r.gc = { lines: gcLog.length, ms, scav, major, first: gcLog[0], last: gcLog.at(-1) }
  }
  try { r.stat = readFileSync(`${out}/stat.${arm}`, 'utf8').trim() } catch {}
  console.log('F ' + JSON.stringify(r))
  if (!ok) { console.log(`INVALID ${tagv} exit=${exited} tail=${tail.slice(-800).replace(/\n/g, ' | ')}`); bad++ }
  if (perf) {
    for (let i = 0; i < 1200 && perf.exitCode === null && perf.signalCode === null; i++) await sleep(100)
    const s = spawnSync('bash', ['-c', `perf script -i ${data} 2>/dev/null > ${data}.txt; rm ${data}`], { stdio: 'inherit' })
    if (s.status === 0) {
      const a = spawnSync('python3', ['-I', `${ROOT}/harness/bl-led.py`, 'one', `${data}.txt`, node ? 'node' : 'ours', String(r.perf?.frames ?? 0), `${out}/led-${arm}.json`], { stdio: 'inherit' })
      if (a.status !== 0) bad++
      rmSync(`${data}.txt`, { force: true })
    }
  }
  if (cg) { const a = spawnSync('python3', ['-I', `${ROOT}/harness/bl-led.py`, 'cg', `${WORK}/cg.out`, out], { stdio: 'inherit' }); if (a.status !== 0) bad++ }
}
process.exit(bad ? 1 : 0)
