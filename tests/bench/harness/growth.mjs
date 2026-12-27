// lab/cpucore: growth.mjs COUNTS STORE node|label:binary... (COUNTS = "1000,4000"). Which functions cost more per message as the session grows:
// perf from the start of each lane, self CPU of the client process only, cut to the send_1to1 and send_group windows. The arm labelled cyc is
// built with the collector statistics and only reports them, one scenario per run.
import { spawn, spawnSync } from 'node:child_process'
const NODE = process.env.BENCH_NODE || 'node', TREE = process.env.TREE, W = process.env.BENCH_WORK
const HZ = 997, PHASES = ['send_1to1', 'send_group']
const [countsArg, store, ...arms] = process.argv.slice(2)
const counts = countsArg.split(',').map(Number)
const llc = spawnSync('perf', ['stat', '-e', 'LLC-load-misses', 'true'], { encoding: 'utf8' })
console.log(`GROWTH llc counter: ${/not supported|not counted/.test(llc.stderr) || llc.status !== 0 ? 'NOT EXPOSED by this runner' : llc.stderr.trim()}`)
const now = () => Number(process.hrtime.bigint()) / 1e9
function lane(cmd, env, data) {
  return new Promise((end) => {
    const p = spawn(cmd[0], cmd.slice(1), { cwd: TREE, env: { ...process.env, ZAPO_BENCH_STORE: store, ZAPO_BENCH_JSON: '1', ...env }, stdio: ['ignore', 'pipe', 'pipe'] })
    const perf = data ? spawn('perf', ['record', '-k', 'CLOCK_MONOTONIC', '-F', String(HZ), '-p', String(p.pid), '-o', data], { stdio: ['ignore', 'inherit', 'inherit'] }) : null
    const closed = perf ? new Promise((r) => perf.on('close', r)) : Promise.resolve()
    const win = {}
    let buf = '', err = ''
    p.stderr.on('data', (d) => { err += d })
    p.stdout.on('data', (d) => {
      const t = now()
      buf += d
      const l = buf.split('\n'); buf = l.pop()
      for (const x of l) {
        const m = /^\[phase-(begin|end)\] (\w+)/.exec(x)
        if (m) (win[m[2]] ??= {})[m[1]] = t
      }
    })
    p.on('close', async (code) => { if (perf) perf.kill('SIGINT'); await closed; end({ code, win, err, pid: p.pid }) })
  })
}
for (const a of arms) {
  const isNode = a === 'node'
  const label = isNode ? 'node' : a.slice(0, a.indexOf(':')), bin = isNode ? null : a.slice(a.indexOf(':') + 1)
  const cmd = isNode ? [NODE, '--perf-basic-prof', '--interpreted-frames-native-stack', '--import', 'tsx', `packages/fake-server/bench-messaging-${store}/messaging.bench.ts`] : [bin]
  if (label === 'cyc') {
    for (const n of counts) for (const ph of PHASES) {
      const r = await lane(cmd, { ZAPO_BENCH_MESSAGES: String(n), ZAPO_BENCH_SCENARIOS: ph }, null)
      const lines = r.err.split('\n').filter((l) => /^\[cycstat\] (ARMED|NO PASSES|passes|Mcycles)/.test(l))
      for (const l of lines) console.log(`GROWTH cyc ${ph} msgs=${n} exit=${r.code} ${l}`)
      if (!lines.length) console.log(`GROWTH cyc ${ph} msgs=${n} exit=${r.code} NO COLLECTOR REPORT`)
    }
    continue
  }
  const per = {}
  for (const n of counts) {
    const data = `${W}/growth-${label}-${n}.data`
    const r = await lane(cmd, { ZAPO_BENCH_MESSAGES: String(n) }, data)
    const text = spawnSync('perf', ['script', '-i', data, '-F', 'pid,time,ip,sym,dso', '--no-inline'], { encoding: 'utf8', maxBuffer: 1 << 30 }).stdout
    for (const ph of PHASES) per[`${ph} ${n}`] = new Map()
    for (const line of text.split('\n')) {
      const m = /^\s*(\d+)\s+([\d.]+):\s+[0-9a-f]+\s+(.*)$/.exec(line)
      if (!m || Number(m[1]) !== r.pid) continue
      const t = Number(m[2])
      for (const ph of PHASES) {
        const w = r.win[ph]
        if (!w || t < w.begin || t > w.end) continue
        const d = /^(.*) \(([^()]*)\)$/.exec(m[3].trim())
        const sym = d ? d[1] : m[3].trim()
        const s = (sym === '[unknown]' && d ? `[unknown] ${d[2].split('/').pop()}` : sym.slice(0, 120)) || '[unresolved]'
        const map = per[`${ph} ${n}`]
        map.set(s, (map.get(s) || 0) + 1)
      }
    }
    for (const ph of PHASES) {
      const total = [...per[`${ph} ${n}`].values()].reduce((x, y) => x + y, 0)
      const w = r.win[ph]
      console.log(`GROWTH ${label} ${ph} msgs=${n} exit=${r.code} wall_s=${w ? (w.end - w.begin).toFixed(2) : 'n/a'} cpu_s=${(total / HZ).toFixed(2)} cpu_us_per_msg=${((total / HZ / n) * 1e6).toFixed(0)}`)
    }
  }
  const [lo, hi] = [counts[0], counts[counts.length - 1]]
  for (const ph of PHASES) {
    const a1 = per[`${ph} ${lo}`], a2 = per[`${ph} ${hi}`]
    const us = (map, k, n) => (((map.get(k) || 0) / HZ / n) * 1e6)
    const rows = [...new Set([...a1.keys(), ...a2.keys()])].map((k) => [k, us(a1, k, lo), us(a2, k, hi)]).sort((x, y) => y[2] - y[1] - (x[2] - x[1]))
    for (const [k, x, y] of rows.slice(0, 40)) console.log(`DIFF ${label} ${ph} | ${k} | ${x.toFixed(1)} | ${y.toFixed(1)} | ${(y - x).toFixed(1)}`)
    for (const [k, , y] of [...rows].sort((x, y) => y[2] - x[2]).slice(0, 90)) console.log(`TOP ${label} ${ph} | ${k} | ${y.toFixed(1)}`)
    console.log(`TOP ${label} ${ph} | (all functions) | ${rows.reduce((s, r) => s + r[2], 0).toFixed(1)}`)
    if (hi > lo) {
      const marg = rows.map(([k, x, y]) => [k, (y * hi - x * lo) / (hi - lo)]).sort((x, y) => y[1] - x[1])
      for (const [k, v] of marg.slice(0, 90)) console.log(`MARG ${label} ${ph} | ${k} | ${v.toFixed(1)}`)
      console.log(`MARG ${label} ${ph} | (all functions) | ${marg.reduce((s, r) => s + r[1], 0).toFixed(1)}`)
    }
    const sum = rows.reduce((s, r) => s + r[2] - r[1], 0)
    console.log(`DIFF ${label} ${ph} | (all functions) | | | ${sum.toFixed(1)}`)
  }
}
