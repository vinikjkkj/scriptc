// lab/cpucore: trace.mjs STORE node|label:binary... : one recv_1to1 run per arm with the MAIN THREAD under strace (no -f: the loop thread of both).
// A loop turn = from the return of one epoll_wait/poll to the entry of the next. TR lines summarise; the raw traces go to the artifact.
import { spawn, spawnSync } from 'node:child_process'
import { createReadStream, createWriteStream, mkdirSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { createGzip } from 'node:zlib'
import { pipeline } from 'node:stream/promises'
const ROOT = process.env.BENCH_DIR, NODE = process.env.BENCH_NODE || 'node', TREE = process.env.TREE
const OUT = `${process.env.BENCH_WORK}/result/trace`
mkdirSync(OUT, { recursive: true })
const [store, ...arms] = process.argv.slice(2)
if (spawnSync('strace', ['-V']).status !== 0) spawnSync('sudo', ['apt-get', 'install', '-y', 'strace'], { stdio: 'inherit' })
const PORT = { mysql: '3306', postgres: '5432', redis: '6379' }[store]
const scenario = process.env.TRACE_SCENARIO ?? 'recv_1to1'
const pct = (v, p) => v.length ? v[Math.min(v.length - 1, Math.floor(p * v.length))] : 0
const dist = (v) => { const s = [...v].sort((a, b) => a - b); return `n=${s.length} p50=${pct(s, 0.5).toFixed(1)} p90=${pct(s, 0.9).toFixed(1)} p99=${pct(s, 0.99).toFixed(1)} max=${(s.at(-1) ?? 0).toFixed(1)}` }
for (const a of arms) {
  const isNode = a === 'node', label = isNode ? 'node' : a.slice(0, a.indexOf(':'))
  if (store !== 'memory' && spawnSync(NODE, [`${ROOT}/harness/resetdb.mjs`, store], { stdio: 'inherit' }).status !== 0) process.exit(3)
  const cmd = isNode ? [NODE, '--import', 'tsx', `packages/fake-server/bench-messaging-${store}/messaging.bench.ts`] : [a.slice(a.indexOf(':') + 1)]
  const file = `${OUT}/${label}.strace`
  const code = await new Promise((end) => {
    const p = spawn('strace', ['-tt', '-T', '-yy', '-s', '48', '--seccomp-bpf', '-f', '-e', 'trace=epoll_wait,epoll_pwait,poll,ppoll,read,readv,recvfrom,recvmsg,write,writev,sendto,sendmsg,execve', '-o', file, ...cmd],
      { cwd: TREE, env: { ...process.env, ZAPO_BENCH_STORE: store, ZAPO_BENCH_JSON: '1', ZAPO_BENCH_SCENARIOS: scenario }, stdio: ['ignore', 'ignore', 'inherit'] })
    const timer = setTimeout(() => p.kill('SIGKILL'), 900000)
    p.on('close', (c) => { clearTimeout(timer); end(c) })
  })
  // -f is needed for --seccomp-bpf; keep the lines of the first pid (the program's main thread) only
  let main = null
  const unfinished = new Map(), ev = []
  for await (const line of createInterface({ input: createReadStream(file), crlfDelay: Infinity })) {
    const m = line.match(/^(\d+)\s+(\d\d):(\d\d):(\d\d\.\d+) (.*)$/)
    if (!m) continue
    main ??= m[1]
    if (m[1] !== main) continue
    const t = (Number(m[2]) * 3600 + Number(m[3]) * 60 + Number(m[4])) * 1000
    let body = m[5]
    if (body.endsWith('<unfinished ...>')) { unfinished.set(m[1], [t, body.slice(0, -16)]); continue }
    let t0 = t
    const r = body.match(/^<\.\.\. \S+ resumed>(.*)$/)
    if (r) { const u = unfinished.get(m[1]); if (!u) continue; t0 = u[0]; body = u[1] + r[1] }
    const dur = Number(body.match(/<([\d.]+)>$/)?.[1] ?? 0) * 1000
    const call = body.match(/^(\w+)\(/)?.[1]
    if (!call) continue
    const ret = Number(body.match(/\) += (-?\d+)/)?.[1] ?? -1)
    if (/poll/.test(call)) { ev.push({ t: t0, end: t0 + dur, k: 'wait', ret, body }); continue }
    const fd = body.match(/^\w+\((\d+)<(.*?)>[,)]/)
    const what = fd ? fd[2] : ''
    const mark = fd && fd[1] === '1' && body.match(/\[phase-(begin|end)\] (\w+)/)
    if (mark) { ev.push({ t: t0, end: t0 + dur, k: 'mark', edge: mark[1], phase: mark[2] }); continue }
    let cls = !fd ? '?' : fd[1] === '2' && body.includes('"RECVT') ? 'recvt' : PORT && new RegExp(`->.*:${PORT}\\]`).test(what) ? 'db' : /^TCP/.test(what) ? 'sock' : /^(pipe|UNIX|socket)/.test(what) ? 'ipc' : 'other'
    ev.push({ t: t0, end: t0 + dur, k: /^(read|recv)/.test(call) ? 'r' : 'w', cls, fd: fd?.[1], ret })
  }
  // where the loop thread spends the phase: blocked in a wait, inside other system calls, or in user code (the rest)
  const b0 = ev.findIndex((e) => e.k === 'mark' && e.edge === 'begin' && e.phase === scenario), b1 = ev.findIndex((e) => e.k === 'mark' && e.edge === 'end' && e.phase === scenario)
  if (b0 >= 0 && b1 > b0) {
    const win = ev.slice(b0 + 1, b1), wall = ev[b1].t - ev[b0].t
    const waits = win.filter((e) => e.k === 'wait'), io = win.filter((e) => e.k === 'r' || e.k === 'w')
    const sum = (v) => v.reduce((t, e) => t + (e.end - e.t), 0)
    console.log(`TRPH ${label} ${scenario} wall_ms=${wall.toFixed(0)} blocked_in_wait_ms=${sum(waits).toFixed(0)} in_io_syscalls_ms=${sum(io).toFixed(0)} rest_ms=${(wall - sum(waits) - sum(io)).toFixed(0)} waits=${waits.length} timed_out_waits=${waits.filter((e) => e.ret === 0).length} timed_out_ms=${sum(waits.filter((e) => e.ret === 0)).toFixed(0)} waits_over_1ms=${waits.filter((e) => e.end - e.t > 1).length} over_10ms=${waits.filter((e) => e.end - e.t > 10).length}`)
    console.log(`TRPH ${label} ${scenario} wait_ms ${dist(waits.map((e) => e.end - e.t))}`)
    for (const cls of ['sock', 'db', 'ipc', 'other']) for (const k of ['r', 'w']) {
      const v = io.filter((e) => e.cls === cls && e.k === k && e.ret > 0)
      if (v.length) console.log(`TRPH ${label} ${scenario} ${cls}.${k} calls=${v.length} bytes=${v.reduce((t, e) => t + e.ret, 0)} size ${dist(v.map((e) => e.ret))} ms=${sum(v).toFixed(0)}`)
    }
  }
  const recvs = ev.filter((e) => e.cls === 'recvt')
  console.log(`TR ${label} exit=${code} events=${ev.length} recvt=${recvs.length}`)
  if (recvs.length) {
    const from = recvs[0].t - 100, to = recvs.at(-1).t + 3000
    const win = ev.filter((e) => e.t >= from && e.t <= to)
    const turns = []
    let cur = null
    for (const e of win) {
      if (e.k === 'wait') { if (cur) { cur.len = e.t - cur.t; turns.push(cur) } cur = { t: e.end, waited: e.end - e.t, ready: e.ret, len: 0, recvt: 0, sockR: 0, sockRn: 0, dbR: 0, dbRn: 0, dbW: 0, sockW: 0, other: 0 }; continue }
      if (!cur) continue
      if (e.cls === 'recvt') cur.recvt++
      else if (e.cls === 'sock' && e.k === 'r') { if (e.ret > 0) { cur.sockR += e.ret; cur.sockRn++ } }
      else if (e.cls === 'sock') cur.sockW++
      else if (e.cls === 'db' && e.k === 'r') { if (e.ret > 0) { cur.dbR += e.ret; cur.dbRn++ } }
      else if (e.cls === 'db') cur.dbW++
      else cur.other++
    }
    console.log(`TR ${label} turns ${dist(turns.map((x) => x.len))} | busy_turns(>5ms)=${turns.filter((x) => x.len > 5).length} | waits_with_0_ready=${turns.filter((x) => x.ready === 0).length}`)
    console.log(`TR ${label} per_turn_with_input sock_bytes ${dist(turns.filter((x) => x.sockR).map((x) => x.sockR))} | sock_reads ${dist(turns.filter((x) => x.sockRn).map((x) => x.sockRn))} | recvt ${dist(turns.filter((x) => x.recvt).map((x) => x.recvt))}`)
    // request/response on each db connection: first write after the last read, to the first read after it
    const pend = new Map(), lat = []
    for (const e of win) { if (e.cls !== 'db') continue; if (e.k === 'w') { if (!pend.has(e.fd)) pend.set(e.fd, e.t) } else if (e.ret > 0 && pend.has(e.fd)) { lat.push(e.t - pend.get(e.fd)); pend.delete(e.fd) } }
    console.log(`TR ${label} db_write_to_reply_read_ms ${dist(lat)} | db_fds=${new Set(win.filter((e) => e.cls === 'db').map((e) => e.fd)).size}`)
    const show = (x) => `at=${Math.round(x.t - recvs[0].t)} len=${x.len.toFixed(1)} ready=${x.ready} recvt=${x.recvt} sockR=${x.sockR}/${x.sockRn} sockW=${x.sockW} dbR=${x.dbR}/${x.dbRn} dbW=${x.dbW} other=${x.other}`
    for (const x of [...turns].sort((p, q) => q.len - p.len).slice(0, 8)) console.log(`TRLONG ${label} ${show(x)}`)
    for (const x of turns.filter((x) => x.t >= recvs[0].t - 20).slice(0, 40)) console.log(`TRSEQ ${label} ${show(x)}`)
    const b = new Map()
    for (const x of turns) { const k = Math.floor((x.t - recvs[0].t) / 100); const s = b.get(k) ?? { turns: 0, recvt: 0, sockR: 0, dbR: 0, dbW: 0 }; s.turns++; s.recvt += x.recvt; s.sockR += x.sockR; s.dbR += x.dbRn; s.dbW += x.dbW; b.set(k, s) }
    for (const [k, s] of [...b].slice(0, 45)) console.log(`TRBUCKET ${label} ${k * 100} turns=${s.turns} recvt=${s.recvt} sockR=${s.sockR} dbReads=${s.dbR} dbWrites=${s.dbW}`)
  }
  await pipeline(createReadStream(file), createGzip(), createWriteStream(`${file}.gz`))
  spawnSync('rm', ['-f', file])
}
