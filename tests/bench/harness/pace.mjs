// pace.mjs <program> <bin> <out-dir> (LAB): CPU of one paced message, ours (the same binary with the runtime's quiet-time actions on or off) beside Node.
// Counters are read from /proc by this parent every 30 s of each window: scheduler ns, user/system ticks, page faults, context switches, messages so far.
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync, readFileSync, readdirSync } from 'node:fs'
import { dbOpen } from './dbstat.mjs'
import { perfStart, perfFinish } from './perfwin.mjs'
const [program, bin, out] = process.argv.slice(2)
const ROOT = process.env.BENCH_DIR, NODE = process.env.BENCH_NODE || 'node', TREE = process.env.TREE
const store = program.replace('messaging-', ''), REP = Number(process.env.REP || 1), KIND = process.env.LAB_KIND || 'count'
mkdirSync(out, { recursive: true })
const OFF = { norom: { SCR_IDLE_ROM: '0' }, nocollect: { SCR_IDLE_COLLECT: '0' }, notrim: { SCR_HEAP_TRIM_MS: '0' }, notext: { SCR_TEXT_DROP: '0' } }
// the text drop's own repeat rules: nofault = the 500 ms timer alone; slow = at most one drop per 10 s, no fault trigger; slownorom = that and no quiet rom drop
const RULE = { nofault: { SCR_TEXT_DROP_FAULTS: '0' }, slow: { SCR_TEXT_DROP_FAULTS: '0', SCR_TEXT_DROP_EVERY_MS: '10000' } }
const ENVS = { all: {}, ...OFF, ...RULE, slownorom: { ...RULE.slow, ...OFF.norom }, none: Object.assign({}, ...Object.values(OFF)), node: {}, base: {}, base2: {}, cand: {}, cap05: { SCR_LAB_CAP_KB: '512' }, cap2: { SCR_LAB_CAP_KB: '2048' } }
// gap = the lab rule in the runtime under test: no repeat after the first text drop, the quiet drop after three usual gaps of silence
ENVS.gap = { SCR_LAB_QUIET_DROP: '1' }
ENVS.gap2 = { SCR_LAB_QUIET_DROP: '1', SCR_LAB_KEEP_MS: '2000' }
ENVS.one = { SCR_LAB_QUIET_DROP: '1', SCR_LAB_ONE_RULE: '1' }
ENVS.one2 = { ...ENVS.one, SCR_LAB_KEEP_MS: '2000' }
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
  const [cmd, args] = arm === 'node' ? [NODE, ['--expose-gc', ...(perf ? ['--perf-basic-prof', '--interpreted-frames-native-stack'] : []), '--import', 'tsx', `packages/fake-server/bench-messaging-${store}/messaging.bench.ts`]] : [arm.startsWith('base') ? process.env.BASE_BIN : arm.startsWith('cap') ? process.env.LAB_BIN : bin, []]
  const lab = { skip: 0, drop: 0 }
  const p = spawn(cmd, args, { cwd: TREE, env, stdio: ['ignore', 'pipe', 'pipe'] })
  const r = { arm, windows: {}, lines: {}, db: {}, enc: {}, qd: {} }
  const db = await dbOpen(store); const snaps = []
  const recs = []
  let cur = null, msgs = 0, timer, rec, tail = '', etail = ''
  const take = () => { try { r.windows[cur].push({ ...sample(p.pid), msgs }) } catch (e) { console.log(String(e)) } }
  p.stderr.on('data', (d) => {
    const lines = (etail + d.toString()).split('\n'); etail = lines.pop()
    for (const l of lines) {
      if (l.startsWith('[labcap]')) { if (cur === 'idle') lab[l.endsWith('skip') ? 'skip' : 'drop']++; continue }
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
        if (perf && (cur === 'pace' || cur === 'idle')) recs.push((rec = perfStart(out, `${arm}-${cur}`, p.pid, arm === 'node')))
      } else {
        if (db && cur === 'pace') snaps.push(db.stats().then((x) => { r.db.end = x }))
        clearInterval(timer); take(); cur = null
        if (rec) { rec.stop(); rec = undefined }
      }
    }
  })
  const code = await new Promise((res) => p.on('exit', (c, s) => res(c ?? s)))
  clearInterval(timer)
  for (const x of recs) await perfFinish(x)
  r.exit = code
  if (db) { await Promise.all(snaps); r.db.rows = await db.rows(); await db.close() }
  const sil = r.windows.idle
  if (sil?.length > 1) {
    const dur = (sil.at(-1).at - sil[0].at) / 1000, at60 = sil.find((x) => x.at - sil[0].at >= 60000)
    console.log(`SIL ${arm}: secs=${dur.toFixed(0)} ms_per_min=${((sil.at(-1).sched - sil[0].sched) / dur * 60).toFixed(2)} rss_avg=${Math.round(sil.reduce((t, x) => t + x.rss, 0) / sil.length)} rss60=${at60?.rss} rss_end=${sil.at(-1).rss} minflt=${sil.at(-1).minflt - sil[0].minflt} ctx=${sil.at(-1).ctxv - sil[0].ctxv} drops=${lab.drop} skips=${lab.skip}`)
  }
  const w = r.windows.pace
  if (w?.length > 1) {
    const a = w[0], b = w[w.length - 1], n = b.msgs
    console.log(`RUN ${arm}${stats ? ' [control]' : ''}${perf ? ' [perf]' : ''}: exit=${code} msgs=${n} sched=${(b.sched - a.sched).toFixed(0)}ms user=${b.user - a.user} sys=${b.sys - a.sys} minflt=${b.minflt - a.minflt} ctx=${b.ctxv - a.ctxv}+${b.ctxn - a.ctxn} per-msg=${((b.sched - a.sched) / n).toFixed(2)}ms rss=${Math.round(w.reduce((s, x) => s + x.rss, 0) / w.length)}kB hwm0=${r.windows.idle?.[0]?.hwm}kB quiet2s5=${r.quiet}kB silent=${r.windows.after?.at(-1)?.rss}kB peak=${(r.windows.after?.at(-1) ?? b).hwm}kB lines=${JSON.stringify(r.lines)}`)
    const tag = `${arm}${stats ? ' [control]' : ''}${perf ? ' [perf]' : ''}`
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
const order = REP % 2 ? arms : [...arms].reverse()
// silence, price and final name their own arms below
const runs = [], controls = []
if (KIND === 'perf') {
  // under perf first, then the same two without it: the CPU figures of the silent and paced windows come from these
  for (const a of REP % 2 ? ['all', 'none', 'node'] : ['node', 'none', 'all']) runs.push(await run(a, { idle: 60, win: 150, perf: true, after: 5 }))
  for (const a of REP % 2 ? ['all', 'node'] : ['node', 'all']) runs.push({ ...(await run(a, { idle: 60, win: 150, after: 5 })), plain: true })
} else if (KIND === 'silence' || KIND === 'price') {
  const set = KIND === 'silence' ? ['base', 'cand', 'base2'] : ['cand', 'cap05', 'cap2', 'node']
  // rotated by the repetition and reversed on even ones: the six orders of three arms, each three times in 18 repetitions
  const turned = set.map((_, i) => set[(i + REP) % set.length])
  for (const a of REP % 2 ? turned : turned.reverse()) runs.push(await run(a, { idle: 630, win: 15, after: 5 }))
} else if (KIND === 'smoke') {
  // preflight: every arm's binary starts and passes a short paced window
  for (const a of ['base', 'cand', 'cap05', 'cap2']) runs.push(await run(a, { idle: 20, win: 15, after: 5 }))
} else if (KIND === 'final') {
  const set = ['base', 'cand', 'base2']
  for (let i = 0; i < set.length; i++) runs.push(await run(set[(i + REP) % set.length], { idle: 30, win: Number(process.env.LAB_GAP) >= 5000 ? 150 : 120 }))
} else {
  for (const a of order) runs.push(await run(a, KIND === 'd' ? { idle: 30, win: 60 } : PROOF ? { idle: 20, win: 30, after: 10 } : { idle: 30, win: KIND === 'burst' ? 272 : Number(process.env.LAB_GAP) >= 5000 ? 150 : 120 }))
  // the control of the switched-off arms: what each env changes, counted in a short run of its own (the stat lines cost CPU, so never in a measured window)
  for (const a of order.filter((x) => x !== 'node' && KIND !== 'd' && KIND !== 'burst')) controls.push(await run(a, { idle: 0, win: PROOF ? 15 : 40, stats: true, after: PROOF ? 5 : 40 }))
}
writeFileSync(`${out}/runs.json`, JSON.stringify({ program, rep: REP, gap: process.env.LAB_GAP, dir: process.env.LAB_DIR, kind: KIND, runs, controls }, null, 1))
if (runs.some((r) => r.exit !== 0 || !(r.windows.pace?.length > 1) || !r.valid)) process.exit(1)
