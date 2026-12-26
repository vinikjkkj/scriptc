// lab/mysqlgap: gap.mjs --store S --out DIR --reps N arm...   (arm = label:binary). Explains the CPU difference between the compiled lane and Node in TIME.
// pass 1: N rotated reps of node, the compiled binary and env variants of it (memory mechanisms off), each under pmon (cpu, user/sys, faults, context switches per phase)
//         with the MySQL server's own counters and statement digests taken around every run (does one arm do more work?).
// pass 2: perf stat --no-inherit (the lane's main thread only): syscall counts, task-clock, faults, hardware counters if the runner has any.
// pass 3: perf record (task-clock sampling) under pmon, samples bucketed by phase and by kind (gapbucket.py).
import { spawnSync, execSync } from 'node:child_process'
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { createRequire } from 'node:module'
const W = process.env.BENCH_WORK, ROOT = process.env.BENCH_DIR, NODE = process.env.BENCH_NODE || 'node', TREE = process.env.TREE
const args = process.argv.slice(2)
let store = 'mysql', out = 'out', reps = 3
const bins = []
for (let i = 0; i < args.length; i++) { const a = args[i]; if (a === '--store') store = args[++i]; else if (a === '--out') out = args[++i]; else if (a === '--reps') reps = Number(args[++i]); else bins.push(a) }
mkdirSync(out, { recursive: true })
const sh = (c) => { try { return execSync(c, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) } catch (e) { return `FAILED(${e.status}) ${e.stderr}` } }
const bin = bins.find((b) => b.startsWith('cand:'))?.slice(5) ?? bins[0].slice(bins[0].indexOf(':') + 1)
const entry = `packages/fake-server/bench-messaging-${store}/messaging.bench.ts`
const base = { ...process.env, ZAPO_BENCH_STORE: store, ZAPO_BENCH_JSON: '1' }
const TUN = 'glibc.malloc.trim_threshold=268435456:glibc.malloc.top_pad=33554432:glibc.malloc.mmap_threshold=33554432'
const ARMS = {
  node: { node: true, env: {} },
  plain: { env: {} },
  busy: { env: { SCR_LAB_BUSY_MS: '3000' } },
  cand: { env: {} },
  notext: { env: { SCR_TEXT_DROP: '0' } },
  notrim: { env: { SCR_HEAP_TRIM_MS: '0', SCR_MAP_SHRINK: '0' } },
  tun: { env: { GLIBC_TUNABLES: TUN } },
  nomem: { env: { SCR_TEXT_DROP: '0', SCR_HEAP_TRIM_MS: '0', SCR_MAP_SHRINK: '0', GLIBC_TUNABLES: TUN, SCR_CYCLE_ARENA_BUDGET: '1073741824' } },
  nointern: { env: { SCR_STRING_INTERN: '0' } },
  nostrar: { env: { SCR_STRING_ARENA: '0' } },
  nocycar: { env: { SCR_CYCLE_ARENA: '0' } },
}
// GAP_ARMS / GAP_PERF: comma lists of the arms of pass 1 and of the perf record pass; GAP_STAT=0 skips pass 2
const listOf = (v, d) => (process.env[v] ? process.env[v].split(',') : d)
const cmdOf = (n, extra = []) => (ARMS[n].node ? [NODE, ...extra, '--import', 'tsx', entry] : [n === 'plain' ? bins.find((b) => b.startsWith('plain:')).slice(6) : bin])
const envOf = (n) => ({ ...base, ...ARMS[n].env })
const resetdb = () => { const r = spawnSync(NODE, [`${ROOT}/harness/resetdb.mjs`, store], { stdio: 'inherit' }); if (r.status !== 0) process.exit(3) }
// MySQL server counters (H3)
let db = null
if (store === 'mysql') {
  const m = createRequire(process.env.ZB_APP + '/package.json')('mysql2/promise')
  db = await m.createConnection({ host: process.env.ZAPO_TEST_MYSQL_HOST, port: Number(process.env.ZAPO_TEST_MYSQL_PORT), user: 'root', password: process.env.ZAPO_TEST_MYSQL_PASSWORD ?? '' })
}
const KEYS = ['Questions', 'Com_select', 'Com_insert', 'Com_update', 'Com_delete', 'Com_replace', 'Com_begin', 'Com_commit', 'Com_set_option', 'Com_stmt_prepare', 'Com_stmt_execute', 'Com_stmt_close', 'Com_stmt_reset', 'Connections', 'Bytes_received', 'Bytes_sent', 'Handler_write']
async function status() { if (!db) return {}; const [rows] = await db.query('SHOW GLOBAL STATUS'); return Object.fromEntries(rows.filter((r) => KEYS.includes(r.Variable_name)).map((r) => [r.Variable_name, Number(r.Value)])) }
const results = { runs: [] }
const PHASES = ['startup', 'send_1to1', 'recv_1to1', 'send_group', 'recv_group']
function phases(pm) {
  const res = {}; let prev = { t_ms: 0, cpu_ms: 0, u_ms: 0, s_ms: 0, minflt: 0, vcsw: 0, ivcsw: 0 }, open = null
  for (const m of pm.marks) {
    const b = /\[phase-(begin|end)\] (\S+)/.exec(m.line); if (!b) continue
    if (b[1] === 'begin') { if (!res.startup) res.startup = diff(m, prev); open = m } else if (open) { res[b[2]] = diff(m, open); open = null }
  }
  return res
}
const diff = (a, b) => ({ wall: a.t_ms - b.t_ms, cpu: a.cpu_ms - b.cpu_ms, u: a.u_ms - b.u_ms, s: a.s_ms - b.s_ms, minflt: a.minflt - b.minflt, vcsw: a.vcsw - b.vcsw, ivcsw: a.ivcsw - b.ivcsw })
async function one(n, rep) {
  resetdb()
  if (db) await db.query('TRUNCATE performance_schema.events_statements_summary_by_digest')
  const s0 = await status()
  const pj = `${out}/${n}.${rep}.pmon.json`
  const r = spawnSync(`${W}/pmon`, ['-o', pj, '--', ...cmdOf(n)], { cwd: TREE, env: envOf(n), maxBuffer: 1 << 28, timeout: 3600e3 })
  const s1 = await status()
  let digests = []
  if (db) { const [rows] = await db.query("SELECT LEFT(DIGEST_TEXT,110) q, COUNT_STAR n FROM performance_schema.events_statements_summary_by_digest WHERE SCHEMA_NAME='zapo_test' OR SCHEMA_NAME IS NULL ORDER BY n DESC LIMIT 60"); digests = rows.map((x) => [x.q, Number(x.n)]) }
  writeFileSync(`${out}/${n}.${rep}.stdout.txt`, r.stdout)
  const pm = JSON.parse(readFileSync(pj, 'utf8'))
  const status_d = Object.fromEntries(Object.keys(s1).map((k) => [k, s1[k] - s0[k]]))
  results.runs.push({ n, rep, exit: pm.exit, pm, ph: phases(pm), status: status_d, digests })
  console.log(`run ${n} rep ${rep} exit=${pm.exit} wall=${pm.wall_ms} self_u=${pm.self_u_ms} self_s=${pm.self_s_ms} self_minflt=${pm.self_minflt} hwm=${pm.rss_peak_kb}`)
}
const names = listOf('GAP_ARMS', ['node', 'cand', 'notext', 'notrim', 'tun', 'nomem'])
for (let rep = 0; rep < reps; rep++) for (let i = 0; i < names.length; i++) await one(names[(i + rep) % names.length], rep)
const med = (xs) => { const s = xs.filter((x) => x != null).sort((a, b) => a - b); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null }
const of = (n) => results.runs.filter((r) => r.n === n)
console.log('===== GAP1 per arm medians (lane process only unless said) =====')
console.log('arm | cpu_self_ms | user_ms | sys_ms | wall_ms | self_minflt | rss_peak_kb | cpu_ru_ms(incl reaped children) | cpu per rep')
for (const n of names) { const rs = of(n); const g = (f) => Math.round(med(rs.map(f))); console.log([n, g((r) => r.pm.cpu_self_ms), g((r) => r.pm.self_u_ms), g((r) => r.pm.self_s_ms), g((r) => r.pm.wall_ms), g((r) => r.pm.self_minflt), g((r) => r.pm.rss_peak_kb), g((r) => r.pm.cpu_ru_ms), rs.map((r) => Math.round(r.pm.cpu_self_ms)).join('/')].join(' | ')) }
console.log('===== GAP1 by phase (medians): cpu / user / sys / wall ms, minflt, voluntary and involuntary context switches =====')
console.log('phase | arm | cpu | user | sys | wall | minflt | vcsw | ivcsw')
for (const p of PHASES) for (const n of names) { const g = (k) => Math.round(med(of(n).map((r) => r.ph[p]?.[k]))); console.log([p, n, ...['cpu', 'u', 's', 'wall', 'minflt', 'vcsw', 'ivcsw'].map(g)].join(' | ')) }
if (db) {
  console.log('===== GAP1 MySQL server counters per run (medians) =====')
  console.log(['counter', ...names].join(' | '))
  for (const k of KEYS) console.log([k, ...names.map((n) => Math.round(med(of(n).map((r) => r.status[k]))))].join(' | '))
  console.log('===== GAP1 statement digests (median count): node | cand | text =====')
  const all = new Set(); for (const r of results.runs) if (r.n === 'node' || r.n === 'cand') for (const [q] of r.digests) all.add(q)
  const cnt = (n, q) => med(of(n).map((r) => r.digests.filter((d) => d[0] === q).reduce((t, d) => t + d[1], 0)))
  for (const [q, a, b] of [...all].map((q) => [q, cnt('node', q), cnt('cand', q)]).sort((x, y) => y[1] - x[1]).slice(0, 45)) console.log(`${a} | ${b} | ${q}`)
}
const last = of('cand')[0]; if (last) console.log('GAP1 scenario output of cand rep 0:\n' + readFileSync(`${out}/cand.0.stdout.txt`, 'utf8').split('\n').filter((l) => /messages|elapsed|perSec|"name"|phase/.test(l)).slice(0, 50).join('\n'))
writeFileSync(`${out}/gap-results.json`, JSON.stringify(results))
// ---------------- perf ----------------
console.log(sh('sudo apt-get update -q >/dev/null && (sudo apt-get install -y -q linux-tools-common "linux-tools-$(uname -r)" >/dev/null || sudo apt-get install -y -q linux-tools-generic >/dev/null); (sudo apt-get install -y -q libc6-dbg >/dev/null); sudo sysctl -w kernel.perf_event_paranoid=-1 kernel.kptr_restrict=0; sudo mount -o remount,mode=755 /sys/kernel/tracing; sudo chmod -R a+rX /sys/kernel/tracing 2>/dev/null; perf --version; echo tools-done'))
const SC = ['read', 'write', 'writev', 'sendto', 'sendmsg', 'recvfrom', 'recvmsg', 'epoll_wait', 'epoll_pwait', 'epoll_ctl', 'poll', 'ppoll', 'futex', 'mmap', 'munmap', 'mprotect', 'madvise', 'brk', 'openat', 'close', 'getrusage', 'timerfd_settime', 'setsockopt', 'nanosleep', 'sched_yield', 'getrandom']
const have = SC.filter((s) => existsSync(`/sys/kernel/tracing/events/syscalls/sys_enter_${s}`))
console.log(`syscall tracepoints readable: ${have.length}/${SC.length}`)
const EV = ['task-clock', 'page-faults', 'context-switches', 'cycles', 'instructions', 'cache-misses', 'branch-misses', ...have.map((s) => `syscalls:sys_enter_${s}`)].join(',')
function pstat(label, cmd, env) {
  const f = `${out}/${label}.stat.txt`
  const r = spawnSync('perf', ['stat', '--no-inherit', '-x', '|', '-o', f, '-e', EV, '--', ...cmd], { cwd: TREE, env, maxBuffer: 1 << 28, timeout: 3600e3 })
  if (!existsSync(f)) return { error: String(r.stderr).slice(-600) }
  return Object.fromEntries(readFileSync(f, 'utf8').split('\n').filter((l) => l.includes('|')).map((l) => { const c = l.split('|'); return [c[2].replace('syscalls:sys_enter_', 'sys_'), c[0]] }))
}
// positive control of the counter: dd does exactly 1234 one-byte writes (+ its own messages on stderr)
const ctl = pstat('control', ['dd', 'if=/dev/zero', 'of=/dev/null', 'bs=1', 'count=1234'], base)
console.log(`GAP2 control dd count=1234: sys_write=${ctl.sys_write} sys_read=${ctl.sys_read} ${ctl.error ?? ''}`)
const st = {}
if (process.env.GAP_STAT !== '0') {
for (const n of ['node', 'cand', 'notext', 'nomem']) { resetdb(); st[n] = pstat(n, cmdOf(n), envOf(n)) }
console.log('===== GAP2 perf stat, main thread of the lane only, whole run =====')
console.log(['event', ...Object.keys(st)].join(' | '))
for (const k of Object.keys(st.cand)) console.log([k, ...Object.values(st).map((s) => s[k])].join(' | '))
}
const prep = Number(process.env.GAP_PERF_REPS || 3)
const got = {}
// the hottest instructions of the ten hottest leaf symbols of the binary: a load or a count write that holds most of a function's samples is a cache miss
function annotate(data, j) {
  const self = cmdOf('cand')[0].split('/').pop()
  const tops = j.syms.filter(([d]) => self.startsWith(d) || d.startsWith(self.slice(0, 18)) || /libc/.test(d)).slice(0, 14)
  console.log(`===== CPU9 compiled rep 0: hottest instructions of the top leaf symbols (percent of the symbol's samples | address: instruction), 3 before each =====`)
  for (const [d, sym, group, ms] of tops) {
    const r = spawnSync('perf', ['annotate', '--stdio', '--no-source', '-i', data, '-s', sym], { cwd: TREE, encoding: 'utf8', maxBuffer: 1 << 28, timeout: 600e3 })
    const ls = String(r.stdout).split('\n').filter((l) => /^\s*(\d+\.\d+)?\s*:\s+[0-9a-f]+:/.test(l))
    const pc = ls.map((l) => Number(/^\s*(\d+\.\d+)/.exec(l)?.[1] ?? 0))
    console.log(`--- ${sym} [${d}] ${ms} ms (${group}); ${ls.length} instructions ${ls.length ? '' : String(r.stderr).slice(-300)}`)
    const hot = pc.map((v, i) => [v, i]).sort((a, b) => b[0] - a[0]).slice(0, 6).filter(([v]) => v >= 3).sort((a, b) => a[1] - b[1])
    for (const [v, i] of hot) { for (let k = Math.max(0, i - 3); k < i; k++) console.log(`        ${ls[k].replace(/\s+/g, ' ').slice(0, 130)}`); console.log(`  ${v.toFixed(1).padStart(5)} ${ls[i].replace(/\s+/g, ' ').slice(0, 130)}`) }
  }
}
for (const n of listOf('GAP_PERF', ['node', 'cand', 'busy'])) {
  got[n] = []
  for (let k = 0; k < (n === 'busy' ? 1 : prep); k++) {
    const data = `${out}/${n}.perf.data`, pj = `${out}/${n}.${k}.rec.pmon.json`, js = `${out}/${n}.${k}.cpu.json`
    for (let attempt = 1; attempt <= 3; attempt++) {
      resetdb()
      const r = spawnSync(`${W}/pmon`, ['-o', pj, '--', 'perf', 'record', '-k', 'CLOCK_MONOTONIC', '-F', '999', '-g', '-e', 'task-clock', '-o', data, '--', ...cmdOf(n, ['--perf-basic-prof', '--interpreted-frames-native-stack'])], { cwd: TREE, env: envOf(n), maxBuffer: 1 << 28, timeout: 3600e3 })
      console.log(`perf record ${n} rep ${k} attempt ${attempt}: rc=${r.status} ${String(r.stderr).split('\n').filter((l) => /perf record|lost|WARN/i.test(l)).slice(-3).join(' ; ')}`)
      if (r.status === 0) break
      console.log(`--- stderr tail\n${String(r.stderr).slice(-2500)}`)
    }
    const b = spawnSync('bash', ['-c', `perf script -i ${data} --show-mmap-events -F comm,pid,tid,time,period,ip,sym,dso 2>/dev/null | python3 ${ROOT}/harness/gapcpu.py ${pj} ${ARMS[n].node ? 'node' : cmdOf(n)[0]} ${js}`], { encoding: 'utf8', maxBuffer: 1 << 28, timeout: 3600e3 })
    if (b.status !== 0) console.log(b.stderr.slice(-3000))
    if (existsSync(js)) got[n].push(JSON.parse(readFileSync(js, 'utf8')))
    if (n === 'cand' && k === 0 && existsSync(js)) annotate(data, JSON.parse(readFileSync(js, 'utf8')))
    spawnSync('rm', ['-f', data])
  }
}
const mm = (n, f) => med(got[n].map((r) => f(r) ?? 0)) ?? 0
const keys = (f, ns) => [...new Set(ns.flatMap((n) => got[n].flatMap((r) => Object.keys(f(r)))))]
console.log('===== CPU1 controls: symbolizer, resolved addresses, planted busy loop (3000 ms asked) =====')
for (const n of Object.keys(got)) console.log(`${n}: reps=${got[n].length} total_ms=${got[n].map((r) => Math.round(r.total)).join('/')} busy_loop_ms=${got[n].map((r) => Math.round(r.busy_ms)).join('/')} resolved=${got[n][0]?.resolved} tool=${got[n][0]?.tool}`)
console.log('===== CPU2 ms of CPU by group, medians of the perf reps: group | compiled | node | compiled-node =====')
let tc = 0, tn = 0
for (const [k, c, v] of keys((r) => r.kinds, ['cand', 'node']).map((k) => [k, mm('cand', (r) => r.kinds[k]), mm('node', (r) => r.kinds[k])]).sort((x, y) => (y[1] - y[2]) - (x[1] - x[2]))) { tc += c; tn += v; console.log(`${k} | ${Math.round(c)} | ${Math.round(v)} | ${Math.round(c - v)}`) }
console.log(`SUM of groups | ${Math.round(tc)} | ${Math.round(tn)} | ${Math.round(tc - tn)}`)
const ru = (n) => med(of(n).map((r) => r.pm.cpu_ru_ms)), self = (n) => med(of(n).map((r) => r.pm.cpu_self_ms))
for (const n of names) console.log(`MEASURED without perf: ${n} cpu_ru=${Math.round(ru(n))} cpu_self=${Math.round(self(n))} rest=${Math.round(ru(n) - self(n))}`)
console.log(`GAP measured cpu_ru compiled-node=${Math.round(ru('cand') - ru('node'))}; sampled sum compiled-node=${Math.round(tc - tn)}; unexplained=${Math.round(ru('cand') - ru('node') - (tc - tn))}`)
for (const n of ['cand', 'node']) console.log(`pids ${n}: ` + keys((r) => r.pids, [n]).map((k) => `${k}=${Math.round(mm(n, (r) => r.pids[k]))}`).join(' ') + ' | threads: ' + keys((r) => r.threads, [n]).map((k) => `${k}=${Math.round(mm(n, (r) => r.threads[k]))}`).join(' '))
console.log('===== CPU3 compiled: program package that owns the sample (nearest source frame on the stack) x kind, ms =====')
for (const [k, v] of keys((r) => r.owners, ['cand']).map((k) => [k, mm('cand', (r) => r.owners[k])]).sort((a, b) => b[1] - a[1]).slice(0, 60)) console.log(`${k} | ${Math.round(v)}`)
const PH = ['startup', 'send_1to1', 'recv_1to1', 'send_group', 'recv_group', 'other']
for (const n of ['cand', 'node']) {
  console.log(`===== CPU5 ${n}: ms by phase x group (medians) | group | ${PH.join(' | ')} =====`)
  for (const k of keys((r) => r.kinds, [n])) console.log([k, ...PH.map((p) => Math.round(mm(n, (r) => r.phk[p]?.[k])))].join(' | '))
}
for (const n of ['cand', 'node']) {
  console.log(`===== CPU6 ${n}: top symbols of rep 0 (rank | ms | ${PH.join('/')} | group | dso | symbol), then its top caller chains =====`)
  ;(got[n][0]?.syms ?? []).forEach(([d, sym, k, v, ph, cs], i) => { console.log(`${i + 1} | ${v} | ${PH.map((p) => ph[p] ?? 0).join('/')} | ${k} | ${d} | ${sym}`); for (const [c, ms] of cs) if (ms >= 3) console.log(`      ${ms} <- ${c}`) })
}
const sum = (f, ns) => { const o = {}; for (const k of keys(f, ns)) o[k] = mm(ns[0], (r) => f(r)[k]); return Object.entries(o).sort((a, b) => b[1] - a[1]) }
console.log('===== CPU7 compiled: group x kind of thing, ms (medians) =====')
for (const g of keys((r) => r.things, ['cand'])) console.log(`${g}: ` + sum((r) => r.things[g] ?? {}, ['cand']).map(([k, v]) => `${k}=${Math.round(v)}`).join(' '))
console.log('===== CPU8 compiled rep 0: group, the 40 emitted functions that asked for the most of it, ms =====')
for (const [g, list] of Object.entries(got.cand?.[0]?.askers ?? {})) { console.log(`--- ${g}`); for (const [f, v] of list) console.log(`${Math.round(v)} | ${f}`) }
for (const n of ['cand', 'node']) { console.log(`===== CPU4 ${n}: top symbols of rep 0 (ms | dso | symbol) =====`); for (const [d, sym, v] of got[n][0]?.top ?? []) console.log(`${v} | ${d} | ${sym}`) }
if (db) await db.end()
