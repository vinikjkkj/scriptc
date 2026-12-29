// pace.mjs <program> <bin> <out-dir> (LAB): CPU of one paced message, ours (the same binary with the runtime's quiet-time actions on or off) beside Node.
// Counters are read from /proc by this parent every 30 s of each window: scheduler ns, user/system ticks, page faults, context switches, messages so far.
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync, readFileSync, readdirSync } from 'node:fs'
import { dbOpen } from './dbstat.mjs'
const [program, bin, out] = process.argv.slice(2)
const ROOT = process.env.BENCH_DIR, NODE = process.env.BENCH_NODE || 'node', TREE = process.env.TREE
const store = program.replace('messaging-', ''), REP = Number(process.env.REP || 1), KIND = process.env.LAB_KIND || 'count'
mkdirSync(out, { recursive: true })
const OFF = { norom: { SCR_IDLE_ROM: '0' }, nocollect: { SCR_IDLE_COLLECT: '0' }, notrim: { SCR_HEAP_TRIM_MS: '0' }, notext: { SCR_TEXT_DROP: '0' } }
// the text drop's own repeat rules: nofault = the 500 ms timer alone; slow = at most one drop per 10 s, no fault trigger; slownorom = that and no quiet rom drop
const RULE = { nofault: { SCR_TEXT_DROP_FAULTS: '0' }, slow: { SCR_TEXT_DROP_FAULTS: '0', SCR_TEXT_DROP_EVERY_MS: '10000' } }
const ENVS = { all: {}, ...OFF, ...RULE, slownorom: { ...RULE.slow, ...OFF.norom }, none: Object.assign({}, ...Object.values(OFF)), node: {} }
// gap = the lab rule in the runtime under test: no repeat after the first text drop, the quiet drop after three usual gaps of silence
ENVS.gap = { SCR_LAB_QUIET_DROP: '1' }
ENVS.gap2 = { SCR_LAB_QUIET_DROP: '1', SCR_LAB_KEEP_MS: '2000' }
ENVS.one = { SCR_LAB_QUIET_DROP: '1', SCR_LAB_ONE_RULE: '1' }
ENVS.one2 = { ...ENVS.one, SCR_LAB_KEEP_MS: '2000' }
ENVS.base = {}
ENVS.base2 = {}
ENVS.cand = {}
ENVS.f1024 = { SCR_LAB_FLOOR: '1024' }
ENVS.f256 = { SCR_LAB_FLOOR: '256' }
const FULL = 'all,gap,gap2,one,one2,none'
const SETS = { a: 'all,norom,notrim,none', b: 'all,nofault,slow,slownorom', c: 'all,gap,none', d: 'gap', est: FULL, first: FULL, burst: 'all,gap,gap2,node' }
if (process.env.LAB_KIND === 'd') ENVS.gap.SCR_LAB_QD_TRACE = '1'
// kind 'first' is the control of the established chat: a new contact per message
if (KIND === 'burst') process.env.LAB_BURST = '5'
const CHAT = process.env.LAB_KIND === 'first' ? 'first' : (process.env.LAB_CHAT || 'est')
const PROOF = process.env.LAB_PROOF === '1'
// the bench's own peer table lives in the measured client: no group members, and only the contacts the chat uses (a new contact per message needs many)
const PEERS = { ZAPO_BENCH_SCENARIOS: 'send_1to1,recv_1to1', ...(CHAT === 'est' ? { ZAPO_BENCH_CONTACTS: '5' } : {}) }
const STATS = { SCR_HEAP_TRIM_STAT: '1', SCR_TEXT_DROP_STAT: '1', SCR_IDLE_COLLECT_STAT: '1' }
function sample(pid) {
  const f = readFileSync(`/proc/${pid}/stat`, 'utf8'); const a = f.slice(f.lastIndexOf(')') + 2).split(' ')
  let ns = 0, ctxv = 0, ctxn = 0, threads = 0
  for (const t of readdirSync(`/proc/${pid}/task`)) {
    try {
      ns += Number(readFileSync(`/proc/${pid}/task/${t}/schedstat`, 'utf8').split(' ')[0])
      const s = readFileSync(`/proc/${pid}/task/${t}/status`, 'utf8')
      ctxv += Number(s.match(/^voluntary_ctxt_switches:\s+(\d+)/m)[1]); ctxn += Number(s.match(/^nonvoluntary_ctxt_switches:\s+(\d+)/m)[1]); threads++
    } catch {}
  }
  const hwm = Number(readFileSync(`/proc/${pid}/status`, 'utf8').match(/^VmHWM:\s+(\d+)/m)[1])
  const rss = Number(readFileSync(`/proc/${pid}/status`, 'utf8').match(/^VmRSS:\s+(\d+)/m)[1])
  return { at: Date.now(), rss, hwm, sched: ns / 1e6, user: Number(a[11]) * 10, sys: Number(a[12]) * 10, minflt: Number(a[7]), majflt: Number(a[9]), ctxv, ctxn, threads }
}
async function run(arm, { idle, win, stats, perf, after = 60 }) {
  if (spawnSync(NODE, [`${ROOT}/harness/resetdb.mjs`, store], { stdio: 'inherit' }).status !== 0) process.exit(3)
  const env = { ...process.env, LAB_CHAT: CHAT, ...PEERS, ...ENVS[arm], ...(stats ? STATS : {}), ...(stats && (arm.startsWith('gap') || arm.startsWith('one')) ? { SCR_LAB_QD_TRACE: '1' } : {}), ZAPO_BENCH_STORE: store, ZAPO_BENCH_JSON: '1', LAB_IDLE_S: String(idle), LAB_WIN_S: String(win), LAB_AFTER_S: String(after), ...(stats ? { LAB_WARM: '20', LAB_SETTLE_S: '5' } : {}) }
  const [cmd, args] = arm === 'node' ? [NODE, ['--expose-gc', ...(perf ? ['--perf-basic-prof', '--interpreted-frames-native-stack'] : []), '--import', 'tsx', `packages/fake-server/bench-messaging-${store}/messaging.bench.ts`]] : [KIND === 'pair' ? process.env[arm === 'cand' ? 'LAB_BIN_CAND' : 'LAB_BIN_BASE'] : bin, []]
  const p = spawn(cmd, args, { cwd: TREE, env, stdio: ['ignore', 'pipe', 'pipe'] })
  const r = { arm, windows: {}, lines: {}, db: {}, enc: {}, qd: {} }
  const db = await dbOpen(store); const snaps = []
  let cur = null, msgs = 0, timer, rec, tail = '', etail = ''
  const take = () => { try { r.windows[cur].push({ ...sample(p.pid), msgs }) } catch (e) { console.log(String(e)) } }
  p.stderr.on('data', (d) => {
    const lines = (etail + d.toString()).split('\n'); etail = lines.pop()
    for (const l of lines) {
      if (l.startsWith('[pass ')) { if (cur === 'pace') (r.passes ??= []).push(l); if (KIND === 'floord') (r.every ??= []).push([cur ?? 'outside', l]); continue }
      if (l.startsWith('[qd]')) {
        const q = l.match(/^\[qd\] (event|cluster).* net=(\d+)/)
        if (q && cur) ((r.qd[cur] ??= { event: [], cluster: [] })[q[1]]).push(Number(q[2]))
        continue
      }
      const m = l.match(/^\[(heaptrim\] window|romdrop|textdrop|idlecollect)/)
      if (m) { if (cur) { const k = `${cur}:${m[1].replace('] window', '')}`; r.lines[k] = (r.lines[k] ?? 0) + 1 } }
      else if (/error|timeout/i.test(l)) console.log(`${l.slice(0, 200)} [${arm}]`)
    }
  })
  p.stdout.on('data', (d) => {
    const lines = (tail + d.toString()).split('\n'); tail = lines.pop()
    for (const l of lines) {
      if (l === '@@T') { msgs++; continue }
      const e = l.match(/^@@ENC (begin|end) (.*)$/)
      if (e) { r.enc[e[1]] = JSON.parse(e[2]); continue }
      const m = l.match(/^@@WIN (\w+) (begin|end)/)
      if (!m) continue
      if (m[2] === 'begin') {
        cur = m[1]; msgs = 0; r.windows[cur] = []; take(); timer = setInterval(take, KIND === 'burst' ? 1000 : 5000)
        if (cur === 'after') setTimeout(() => { try { r.quiet = sample(p.pid).rss } catch {} }, 2500)
        if (db && cur === 'pace') snaps.push(db.stats().then((x) => { r.db.begin = x }))
        if (perf && cur === 'pace') rec = spawn('perf', ['record', '-e', 'task-clock', '-c', '100000', '--call-graph', arm === 'node' ? 'fp' : 'dwarf', '-o', `${out}/perf-${arm}.data`, '-p', String(p.pid)], { stdio: 'inherit' })
      } else {
        if (db && cur === 'pace') snaps.push(db.stats().then((x) => { r.db.end = x }))
        clearInterval(timer); take(); cur = null
        if (rec) rec.kill('SIGINT') // our own child
      }
    }
  })
  const code = await new Promise((res) => p.on('exit', (c, s) => res(c ?? s)))
  clearInterval(timer)
  if (rec) { if (rec.exitCode === null && rec.signalCode === null) await new Promise((res) => rec.on('exit', res)); spawnSync('bash', ['-c', `perf script -i ${out}/perf-${arm}.data 2>/dev/null | gzip > ${out}/perf-${arm}.script.gz; rm ${out}/perf-${arm}.data`], { stdio: 'inherit' }) }
  r.exit = code
  if (db) { await Promise.all(snaps); r.db.rows = await db.rows(); await db.close() }
  const w = r.windows.pace
  if (w?.length > 1) {
    const a = w[0], b = w[w.length - 1], n = b.msgs
    console.log(`RUN ${arm}${stats ? ' [control]' : ''}: exit=${code} msgs=${n} sched=${(b.sched - a.sched).toFixed(0)}ms user=${b.user - a.user} sys=${b.sys - a.sys} minflt=${b.minflt - a.minflt} ctx=${b.ctxv - a.ctxv}+${b.ctxn - a.ctxn} per-msg=${((b.sched - a.sched) / n).toFixed(2)}ms rss=${Math.round(w.reduce((s, x) => s + x.rss, 0) / w.length)}kB hwm0=${r.windows.idle?.[0]?.hwm}kB quiet2s5=${r.quiet}kB silent=${r.windows.after?.at(-1)?.rss}kB peak=${(r.windows.after?.at(-1) ?? b).hwm}kB lines=${JSON.stringify(r.lines)}`)
    const tag = `${arm}${stats ? ' [control]' : ''}`
    const d = (k) => (r.enc.end?.[k] ?? 0) - (r.enc.begin?.[k] ?? 0)
    const first = d('sent_pkmsg') + d('recv_pkmsg'), plain = d('sent_msg') + d('recv_msg')
    r.valid = Boolean(r.enc.begin && r.enc.end) && (CHAT === 'est' ? first === 0 && plain > 0 : first > 0)
    console.log(`ENC ${tag}: chat=${CHAT} msgs=${n} sent first-contact=${d('sent_pkmsg')} plain=${d('sent_msg')} received first-contact=${d('recv_pkmsg')} plain=${d('recv_msg')} ${r.valid ? 'VALID' : 'INVALID'}`)
    const i = r.windows.idle
    if (i?.length > 1) console.log(`IDLE ${tag}: ${((i.at(-1).sched - i[0].sched) / ((i.at(-1).at - i[0].at) / 60000)).toFixed(0)} ms/min over ${((i.at(-1).at - i[0].at) / 1000).toFixed(0)} s, rss=${i.at(-1).rss}kB`)
    if (r.db.begin && r.db.end) console.log(`DB ${tag}: msgs=${n} per-msg ${Object.keys(r.db.end).map((k) => [k, (r.db.end[k] - (r.db.begin[k] ?? 0)) / n]).filter((x) => x[1] >= 0.05).map((x) => `${x[0]}=${x[1].toFixed(2)}`).join(' ')} | rows ${JSON.stringify(r.db.rows)}`)
    for (const [k, v] of Object.entries(r.qd)) {
      const big = v.cluster.filter((x) => x >= 128), small = v.cluster.filter((x) => x < 128)
      console.log(`EVENT ${tag} ${k}: msgs=${k === 'pace' ? n : 0} events=${v.event.length} clusters=${v.cluster.length} over128=${big.length} min-over=${big.length ? Math.min(...big) : '-'} max-under=${small.length ? Math.max(...small) : '-'} event-nets=${k === 'pace' ? '-' : v.event.join(',') || '-'}`)
    }
  } else console.log(`RUN ${arm}: exit=${code} NO pace window`)
  return r
}
const arms = (process.env.LAB_ARMS || SETS[KIND] || 'all,none,node').split(',')
for (const a of arms) if (!ENVS[a]) { console.error(`unknown arm ${a}`); process.exit(2) }
const FLOOR = ['base', 'f1024', 'f256', 'base2']
const TRIO = ['base', 'f1024', 'base2']
const three = KIND === 'pair' ? ['base', 'cand', 'base2'] : TRIO
const turned = three.map((_, i) => three[(i + REP - 1) % 3])
const order = KIND === 'floor' ? FLOOR.map((_, i) => FLOOR[(i + REP - 1) % 4]) : KIND === 'floor2' || KIND === 'pair' ? (Math.floor((REP - 1) / 3) % 2 ? turned.reverse() : turned) : REP % 2 ? arms : [...arms].reverse()
const runs = [], controls = []
const passes = (r) => {
  const w = r.windows.pace; if (!w) return
  const n = w[w.length - 1].msgs, by = {}
  for (const l of r.passes ?? []) { const f = l.slice(6, -1).split(' '); const b = (by[f[0]] ??= [0, 0, 0, 0]); b[0]++; b[1] += Number(f[2]); b[2] += Number(f[3]); b[3] += Number(f[5]) }
  console.log(`PASSES ${r.arm}: msgs=${n} ` + (Object.entries(by).map(([k, b]) => `${k}: passes/msg=${(b[0] / n).toFixed(3)} visits/msg=${(b[1] / n).toFixed(0)} freed/msg=${(b[2] / n).toFixed(1)} visits/pass=${(b[1] / b[0]).toFixed(0)} us/msg=${(b[3] / n / 1000).toFixed(0)}`).join(' | ') || 'none'))
  delete r.passes
}
// would the pass have been judged paid or unpaid differently with a floor of 4096 and of 1024: every pass of the whole process
const decisions = (r) => {
  let n = 0, differ = 0, u4 = 0, u1 = 0, pos = 0
  const why = {}, phase = {}, shown = []
  for (const [w, l] of r.every ?? []) {
    const f = l.slice(6, -1).split(' '), visits = Number(f[2]), freed = Number(f[3])
    const p4 = visits < 4096 + freed * 64, p1 = visits < 1024 + freed * 64
    n++; why[f[0]] = (why[f[0]] ?? 0) + 1
    if (!p4) u4++
    if (!p1) u1++
    if (p4 !== p1) { differ++; phase[w] = (phase[w] ?? 0) + 1; if (shown.length < 12) shown.push(`${w}:${f[0]} visits=${visits} freed=${freed} live=${f[4]}`) }
  }
  console.log(`DECIDE ${r.arm}: passes=${n} triggers=${JSON.stringify(why)} unpaid4096=${u4} unpaid1024=${u1} differ=${differ} by-window=${JSON.stringify(phase)}`)
  for (const s of shown) console.log(`DIFF ${r.arm}: ${s}`)
  delete r.every; delete r.passes
}
if (KIND === 'floord') {
  for (const a of ['base', 'f1024']) { ENVS[a].SCR_LAB_PASS = '1'; const r = await run(a, { idle: 30, win: PROOF ? 20 : Number(process.env.LAB_GAP) >= 5000 ? 150 : 120 }); decisions(r); runs.push(r) }
} else if (KIND === 'floorc') {
  for (const a of ['base', 'f1024', 'f256']) { ENVS[a].SCR_LAB_PASS = '1'; const r = await run(a, { idle: 0, win: PROOF ? 20 : Number(process.env.LAB_GAP) >= 5000 ? 150 : 120, after: 10 }); passes(r); runs.push(r) }
} else if (KIND === 'perf') {
  for (const a of ['all', 'node']) runs.push(await run(a, { idle: 0, win: PROOF ? 30 : 150, perf: true }))
} else {
  for (const a of order) runs.push(await run(a, KIND === 'd' ? { idle: 30, win: 60 } : PROOF ? { idle: 20, win: 30, after: 10 } : { idle: 30, win: KIND === 'burst' ? 272 : Number(process.env.LAB_GAP) >= 5000 ? 150 : 120 }))
  // the control of the switched-off arms: what each env changes, counted in a short run of its own (the stat lines cost CPU, so never in a measured window)
  for (const a of order.filter((x) => x !== 'node' && KIND !== 'd' && KIND !== 'burst' && KIND !== 'floor' && KIND !== 'floor2' && KIND !== 'pair')) controls.push(await run(a, { idle: 0, win: PROOF ? 15 : 40, stats: true, after: PROOF ? 5 : 40 }))
}
writeFileSync(`${out}/runs.json`, JSON.stringify({ program, rep: REP, gap: process.env.LAB_GAP, dir: process.env.LAB_DIR, kind: KIND, runs, controls }, null, 1))
if (runs.some((r) => r.exit !== 0 || !(r.windows.pace?.length > 1) || !r.valid)) process.exit(1)
