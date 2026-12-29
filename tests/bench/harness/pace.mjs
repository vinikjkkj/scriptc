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
// refault: pop = the stand-in that maps resident pages back on wake; all2 = the A/A arm; nofault/popnofault = without the fault-triggered repeat of the text drop
ENVS.all2 = {}
ENVS.pop = { SCR_LAB_POP: '1' }
ENVS.popnofault = { ...ENVS.pop, ...RULE.nofault }
ENVS.hold = {}
ENVS.base = {}
ENVS.base2 = {}
ENVS.w1 = { SCR_LAB_WAKE: '1' }
ENVS.w2 = { SCR_LAB_WAKE: '2' }
ENVS.w2r = { SCR_LAB_WAKE: '2', SCR_LAB_ROMQ: '300' }
const FULL = 'all,gap,gap2,one,one2,none'
const SETS = { a: 'all,norom,notrim,none', b: 'all,nofault,slow,slownorom', c: 'all,gap,none', d: 'gap', s1: 'all,norom,notext,notrim,nocollect,none', s2: 'all,all2,pop,nofault,popnofault,none', trace: 'all,pop,none', why: 'all,w2', s4: 'base,hold,base2,node', s5: 'base,hold,base2', s3: 'all,all2,w1,w2,w2r,none', est: FULL, first: FULL, burst: 'all,gap,gap2,node' }
if (process.env.LAB_KIND === 'd') ENVS.gap.SCR_LAB_QD_TRACE = '1'
// kind 'first' is the control of the established chat: a new contact per message
if (KIND === 'burst') process.env.LAB_BURST = '5'
const CHAT = process.env.LAB_KIND === 'first' ? 'first' : (process.env.LAB_CHAT || 'est')
const PROOF = process.env.LAB_PROOF === '1'
// the bench's own peer table lives in the measured client: no group members, and only the contacts the chat uses (a new contact per message needs many)
const PEERS = { ZAPO_BENCH_SCENARIOS: 'send_1to1,recv_1to1', ...(CHAT === 'est' ? { ZAPO_BENCH_CONTACTS: '5' } : {}) }
const STATS = { SCR_LAB_ACT: '1' }
const BPF = `BEGIN { printf("@@BPF begin\\n"); }
kprobe:handle_mm_fault /pid == $1/ { $v = (struct vm_area_struct *)arg0; $f = $v->vm_file; $fl = $v->vm_flags; @t[tid] = nsecs; @c[tid] = $f == 0 ? "anon" : str($f->f_path.dentry->d_name.name); @x[tid] = ($fl & 4) != 0 ? 1 : ($fl & 2) != 0 ? 2 : 0; @u[tid] = (arg2 & 0x40) != 0 ? 1 : 0; }
kretprobe:handle_mm_fault /@t[tid]/ { @fault_ns[@c[tid], @x[tid], @u[tid]] = sum(nsecs - @t[tid]); @fault_n[@c[tid], @x[tid], @u[tid]] = count(); delete(@t[tid]); }
tracepoint:syscalls:sys_enter_madvise /pid == $1/ { @m[tid] = nsecs; @adv[tid] = args->behavior; }
tracepoint:syscalls:sys_exit_madvise /@m[tid]/ { @madv_ns[@adv[tid]] = sum(nsecs - @m[tid]); @madv_n[@adv[tid]] = count(); delete(@m[tid]); }
interval:s:70 { printf("@@BPF end\\n"); exit(); }
END { clear(@t); clear(@m); clear(@c); clear(@x); clear(@u); clear(@adv); }
`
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
  const [cmd, args] = arm === 'node' ? [NODE, ['--expose-gc', ...(perf ? ['--perf-basic-prof'] : []), '--import', 'tsx', `packages/fake-server/bench-messaging-${store}/messaging.bench.ts`]] : [arm.startsWith('base') ? process.env.LAB_BASE_BIN : bin, []]
  const p = spawn(cmd, args, { cwd: TREE, env, stdio: ['ignore', 'pipe', 'pipe'] })
  const r = { arm, windows: {}, lines: {}, db: {}, enc: {}, qd: {}, act: {} }
  let bpf, bpfOut = '', bpfN = null, bpfDone
  const db = await dbOpen(store); const snaps = []
  let cur = null, msgs = 0, timer, rec, tail = '', etail = ''
  const take = () => { try { r.windows[cur].push({ ...sample(p.pid), msgs }) } catch (e) { console.log(String(e)) } }
  p.stderr.on('data', (d) => {
    const lines = (etail + d.toString()).split('\n'); etail = lines.pop()
    for (const l of lines) {
      const am = l.match(/\[labact\] (\w+) us=(-?\d+) a=(\d+) b=(\d+)/)
      if (am) { if (cur) { const x = ((r.act[cur] ??= {})[am[1]] ??= { n: 0, us: 0, a: 0, b: 0 }); x.n++; x.us += Number(am[2]); x.a += Number(am[3]); x.b += Number(am[4]) } continue }
      if (l.startsWith('[why]')) { if (cur === 'pace') console.log(`${arm} ${l}`); continue }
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
        if (KIND === 'trace' && cur === 'pace') {
          writeFileSync(`${out}/t.bt`, BPF)
          bpf = spawn('sudo', ['bpftrace', `${out}/t.bt`, String(p.pid)], { env: { ...process.env, BPFTRACE_MAX_STRLEN: '40' }, stdio: ['ignore', 'pipe', 'inherit'] })
          bpf.stdout.on('data', (x) => { const s = x.toString(); bpfOut += s; if (s.includes('@@BPF begin')) bpfN = msgs; if (s.includes('@@BPF end')) r.bpfMsgs = msgs - bpfN })
          bpfDone = new Promise((res) => bpf.on('exit', res))
        }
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
  if (bpf) { await bpfDone; r.bpf = bpfOut; console.log(`BPF ${arm}: msgs=${r.bpfMsgs}\n${bpfOut}`) }
  if (db) { await Promise.all(snaps); r.db.rows = await db.rows(); await db.close() }
  const w = r.windows.pace
  if (w?.length > 1) {
    const a = w[0], b = w[w.length - 1], n = b.msgs
    console.log(`RUN ${arm}${stats ? ' [control]' : ''}: exit=${code} msgs=${n} sched=${(b.sched - a.sched).toFixed(0)}ms user=${b.user - a.user} sys=${b.sys - a.sys} minflt=${b.minflt - a.minflt} ctx=${b.ctxv - a.ctxv}+${b.ctxn - a.ctxn} per-msg=${((b.sched - a.sched) / n).toFixed(2)}ms rss=${Math.round(w.reduce((s, x) => s + x.rss, 0) / w.length)}kB hwm0=${r.windows.idle?.[0]?.hwm}kB quiet2s5=${r.quiet}kB silent=${r.windows.after?.at(-1)?.rss}kB peak=${(r.windows.after?.at(-1) ?? b).hwm}kB lines=${JSON.stringify(r.lines)}`)
    const tag = `${arm}${stats ? ' [control]' : ''}`
    const d = (k) => (r.enc.end?.[k] ?? 0) - (r.enc.begin?.[k] ?? 0)
    const first = d('sent_pkmsg') + d('recv_pkmsg'), plain = d('sent_msg') + d('recv_msg')
    r.valid = Boolean(r.enc.begin && r.enc.end) && (CHAT === 'est' ? first === 0 && plain > 0 : first > 0)
    if (r.act.pace) console.log(`ACT ${tag}: msgs=${n} per-msg ${Object.entries(r.act.pace).map(([k, x]) => `${k}:n=${(x.n / n).toFixed(2)},us=${(x.us / n).toFixed(0)},a=${(x.a / x.n).toFixed(0)},b=${(x.b / x.n).toFixed(0)}`).join(' ')}`)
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
const order = KIND === 's4' || KIND === 's5' ? arms.map((_, i) => arms[(i + REP - 1) % arms.length]) : REP % 2 ? arms : [...arms].reverse()
const runs = [], controls = []
if (KIND === 'perf') {
  for (const a of ['all', 'none', 'node']) runs.push(await run(a, { idle: 0, win: PROOF ? 30 : 150, perf: true }))
} else if (KIND === 'why') {
  for (const a of order) { ENVS[a].SCR_LAB_WHY = '1'; runs.push(await run(a, { idle: 0, win: 22, after: 2 })) }
} else if (KIND === 'trace') {
  for (const a of order) runs.push(await run(a, { idle: 0, win: 85, stats: true, after: 2 }))
} else {
  for (const a of order) runs.push(await run(a, KIND === 'd' ? { idle: 30, win: 60 } : PROOF ? { idle: 20, win: 30, after: 10 } : { idle: 30, win: KIND === 'burst' ? 272 : 125, after: KIND === 's5' ? 62 : 15 }))
  // the control of the switched-off arms: what each env changes, counted in a short run of its own (the stat lines cost CPU, so never in a measured window)
  for (const a of order.filter((x) => x !== 'node' && x !== 'all2' && KIND !== 's4' && KIND !== 's5' && KIND !== 'd' && KIND !== 'burst' && REP === 1)) controls.push(await run(a, { idle: 0, win: PROOF ? 15 : 40, stats: true, after: PROOF ? 5 : 40 }))
}
writeFileSync(`${out}/runs.json`, JSON.stringify({ program, rep: REP, gap: process.env.LAB_GAP, dir: process.env.LAB_DIR, kind: KIND, runs, controls }, null, 1))
if (runs.some((r) => r.exit !== 0 || !(r.windows.pace?.length > 1) || !r.valid)) process.exit(1)
