// drain.mjs <program> <bin> <out-dir> (LAB): the same binary with the idle drain off | on, beside Node: resident at the idle points, CPU of each burst,
// the first sixty sends after the long idle, a minute of sends at four gaps. mysql also gets a heap walk at point 6, off | on.
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, existsSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { point, cpu, table } from './procstat.mjs'
const [program, plain, out] = process.argv.slice(2)
const W = process.env.BENCH_WORK, ROOT = process.env.BENCH_DIR, NODE = process.env.BENCH_NODE || 'node', TREE = process.env.TREE
const store = program.replace('messaging-', ''), REPS = Number(process.env.REPS || 2)
mkdirSync(out, { recursive: true })
const POINTS = { before: [['p1', 5]], one2: [['p4', 5]], grp2: [['p5', 5], ['p6', 90]] }
async function run(arm, cmd, args, extra, onPoint) {
  if (spawnSync(NODE, [`${ROOT}/harness/resetdb.mjs`, store], { stdio: 'inherit' }).status !== 0) process.exit(3)
  const p = spawn(cmd, args, { cwd: TREE, env: { ...process.env, ZAPO_BENCH_STORE: store, ZAPO_BENCH_JSON: '1', ...extra }, stdio: ['ignore', 'pipe', 'pipe'] })
  const r = { arm, points: {}, cpu: {}, lat: [], drains: {}, wakes: {}, trims: {} }
  let win = 'startup', winAt = Date.now(), tail = '', etail = ''
  r.trimlog = {}
  const open = {}
  let sampler, codeSampler
  r.avg = {}
  p.stderr.on('data', (d) => {
    const lines = (etail + d.toString()).split('\n'); etail = lines.pop()
    for (const l of lines) {
      const m = l.match(/^\[drain\] nodes=(\d+) blocks=(\d+) us=(\d+)/)
      if (m) { const w = (r.drains[win] ??= { n: 0, us: 0, blocks: 0 }); w.n++; w.us = Math.max(w.us, +m[3]); w.blocks += +m[1] + +m[2] }
      else if (l.startsWith('[lab] pass why=')) { const x = l.match(/why=(\w+) us=(\d+)/); const w = ((r.passes ??= {})[`${win}:${x[1]}`] ??= { n: 0, us: 0, max: 0 }); w.n++; w.us += +x[2]; w.max = Math.max(w.max, +x[2]) }
      else if (l.startsWith('[lab] gap ms=')) { (r.gaps ??= []).push(`${win}:${l.slice(13)}`) }
      else if (l.startsWith('[heaptrim] sweep')) { // the sweep's time counts as trim time
        const us = Number(l.match(/ us=(\d+)/)?.[1] ?? 0), pages = Number(l.match(/ pages=(\d+)/)?.[1] ?? 0)
        const w = (r.trims[win] ??= { n: 0, us: 0, kb: 0 }); w.us += us
        const q = (r.sweeps ??= {})[win] ??= { n: 0, us: 0, max: 0, pages: 0 }; q.n++; q.us += us; q.pages += pages; q.max = Math.max(q.max, us)
      }
      else if (l.startsWith('[romdrop]') || l.startsWith('[textdrop]')) (r.rom ??= []).push(`${win}:${((Date.now() - winAt) / 1000).toFixed(1)}`)
      else if (l.startsWith('[heaptrim] window')) { (r.trimlog[win] ??= []).push([Date.now() - winAt, Number(l.match(/ us=(\d+)/)?.[1] ?? 0), Number(l.match(/releasedKiB=(\d+)/)?.[1] ?? 0)]); const w = (r.trims[win] ??= { n: 0, us: 0, kb: 0 }); w.n++; w.us += Number(l.match(/ us=(\d+)/)?.[1] ?? 0); w.kb += Number(l.match(/releasedKiB=(\d+)/)?.[1] ?? 0) }
      else if ((l.startsWith('[wake]'))) { const k = l.slice(7); const w = (r.wakes[win] ??= {}); w[k] = (w[k] ?? 0) + 1 }
      else if (l.startsWith('[sqlidle]')) { const k = /RELEASED$/.test(l) ? (l.endsWith('QUIET-RELEASED') ? 'quiet' : 'window') : 'kept'; const w = ((r.sql ??= {})[win] ??= {}); w[k] = (w[k] ?? 0) + 1 }
      else if (/error|timeout|walker/i.test(l)) console.log(`${l.slice(0, 200)} [${arm}]`)
    }
  })
  const seen = (l) => {
    let m = l.match(/^@@(IDLE|MARK) (\S+) (begin|end)/)
    if (m) {
      const [, kind, name, edge] = m
      win = edge === 'begin' ? name : `after_${name}`
      winAt = Date.now()
      clearInterval(codeSampler)
      if (edge === 'begin' && name === 'grp2') codeSampler = setInterval(() => { try { const m = point(p.pid, cmd).maps; (r.code ??= []).push(`${((Date.now() - winAt) / 1000).toFixed(0)}:${m.match(/exe_code=(\d+)/)?.[1]}+${m.match(/exe_rodata=(\d+)/)?.[1]}+${m.match(/libs=(\d+)/)?.[1]}`) } catch {} }, 5000)
      clearInterval(sampler)
      if (edge === 'begin' && kind === 'MARK' && /^t\d+$/.test(name)) {
        const xs = []
        sampler = setInterval(() => { try { xs.push(Number(readFileSync(`/proc/${p.pid}/status`, 'utf8').match(/VmRSS:\s+(\d+)/)[1])); r.avg[name] = Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) } catch {} }, 1000)
      }
      try {
        if (edge === 'begin') open[name] = { ...cpu(p.pid), at: Date.now() }
        else if (open[name]) { const c = cpu(p.pid); r.cpu[name] = { flt: c.flt - open[name].flt, tick: c.tick - open[name].tick, sched: c.sched - open[name].sched, wall: Date.now() - open[name].at } }
      } catch (e) { console.log(String(e)) }
      // the bursts are what runs between two idle windows
      try {
        if (kind === 'IDLE' && edge === 'end') open[`burst_after_${name}`] = { ...cpu(p.pid), at: Date.now() }
        if (kind === 'IDLE' && edge === 'begin') for (const k of Object.keys(open)) if (k.startsWith('burst_after_') && !r.cpu[k]) { const c = cpu(p.pid); r.cpu[k] = { flt: c.flt - open[k].flt, tick: c.tick - open[k].tick, sched: c.sched - open[k].sched, wall: Date.now() - open[k].at } }
      } catch (e) { console.log(String(e)) }
      if (kind === 'IDLE' && edge === 'begin') for (const [n, secs] of POINTS[name] ?? []) setTimeout(() => {
        try { r.points[n] = point(p.pid, cmd); console.log(`POINT ${n} rss=${r.points[n].rss} hwm=${r.points[n].hwm} ${r.points[n].maps} [${arm}]`) } catch (e) { console.log(String(e)) }
        onPoint?.(n, p)
      }, secs * 1000)
    } else if ((m = l.match(/^@@LAT (.*)/))) r.lat = m[1].split(',').map(Number)
    else if ((m = l.match(/^@@LAT10 (.*)/))) console.log(`LAT10 ${arm} ${m[1]}`)
    else if (/^sent \d+ at/.test(l)) console.log(`${l} [${arm}]`)
  }
  p.stdout.on('data', (d) => { const lines = (tail + d.toString()).split('\n'); tail = lines.pop(); lines.forEach(seen) })
  const code = await new Promise((res) => p.on('exit', (c, s) => res(c ?? s)))
  clearInterval(sampler)
  for (const n of ['one1', 'grp1', 'one2', 'grp2']) {
    const xs = r.trimlog[n] ?? []
    const sum = (ys) => `n=${ys.length} us=${ys.reduce((a, b) => a + b[1], 0)} kb=${ys.reduce((a, b) => a + b[2], 0)}`
    const cut = n === 'grp2' ? 20000 : 3000
    console.log(`SPLIT ${arm} ${n} first${cut / 1000}s ${sum(xs.filter((x) => x[0] < cut))} rest ${sum(xs.filter((x) => x[0] >= cut))} | ${xs.map((x) => `${(x[0] / 1000).toFixed(1)}:${x[1]}:${x[2]}`).join(' ')}`)
  }
  clearInterval(codeSampler)
  if (r.sweeps) console.log(`SWEEP ${arm} ${Object.entries(r.sweeps).map(([k, v]) => `${k}:${v.n}:${v.us}:${v.max}:${v.pages}`).join(' ')}`)
  console.log(`PASS ${arm} ${Object.entries(r.passes ?? {}).map(([k, v]) => `${k}:n=${v.n}:us=${v.us}:max=${v.max}`).join(' ')}`)
  console.log(`CODE ${arm} code+rodata+libs KiB after traffic ${(r.code ?? []).join(' ')}`)
  console.log(`ROM ${arm} ${(r.rom ?? []).filter((x) => /grp2|after_/.test(x)).join(' ')}`)
  console.log(`SQL ${arm} ${JSON.stringify(r.sql ?? {})}`)
  console.log(`CPU ${arm} ${JSON.stringify(Object.fromEntries(Object.entries(r.cpu).filter(([k]) => /^(t\d+|f60)$/.test(k)).map(([k, v]) => [k, v.tick])))} avg_kib=${JSON.stringify(r.avg)}`)
  console.log(`run ${arm}: exit=${code} points=${Object.keys(r.points).length} lat=${r.lat.length}`)
  console.log(`RUN ${JSON.stringify({ ...r, points: Object.fromEntries(Object.entries(r.points).map(([k, v]) => [k, [v.rss, v.hwm]])) })}`)
  return r
}
const on = { SCR_IDLE_DRAIN: '1', SCR_IDLE_DRAIN_STAT: '1' }
const ARMS = process.env.LAB_ARMS === 'pair' ? { off: { LAB_BIN: process.env.LAB_BASE_BIN }, on: {} } // two binaries: main | candidate
  : { off: { SCR_SQLITE_IDLE_RELEASE_MS: '0' }, on: {} } // one binary: the sqlite window release off | as shipped
process.env.SCR_SQLITE_IDLE_STAT = '1'
process.env.SCR_IDLE_COLLECT_STAT = '1'
process.env.SCR_LAB_TRACE = '1'
process.env.SCR_TEXT_DROP_STAT = '1' // when the read-only drop ran, and whether it did after traffic
process.env.SCR_HEAP_TRIM_STAT = '1' // both arms: the trim's own time
const runs = []
const names = Object.keys(ARMS)
const REP = Number(process.env.REP || 0)
for (let i = REP ? REP - 1 : 0; i < (REP || REPS); i++) for (const a of i % 2 ? [...names].reverse() : names) runs.push(await run(a, ARMS[a].LAB_BIN ?? plain, [], ARMS[a]))
const syms = spawnSync('nm', ['-n', '--defined-only', plain], { maxBuffer: 1 << 28 }).stdout.toString().split('\n').map((l) => l.split(' ')).filter((f) => f.length === 3).map((f) => [parseInt(f[0], 16), f[2]])
const base = syms.find((s) => s[1] === 'scr_loop_run')?.[0] ?? 0
const nameOf = (a) => { let n = '?'; for (const [at, s] of syms) { if (at > a) break; n = s } return n }
for (const r of runs.filter((r) => r.arm === 'on').slice(0, 1)) for (const w of ['grp2', 't5000', 'before']) for (const [k, n] of Object.entries(r.wakes[w] ?? {}).sort((a, b) => b[1] - a[1]).slice(0, 8)) console.log(`WAKE ${w} x${n} ${k} ${nameOf(base + Number(k.split('off=')[1]))}`)
const t = `### ${program}: drain off | on (same binary), Node beside\n\n${table(runs)}\n`
console.log(t); writeFileSync(`${out}/summary.md`, t); writeFileSync(`${out}/runs.json`, JSON.stringify(runs, null, 1))
