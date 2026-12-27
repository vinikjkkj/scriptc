// lab/cpucore: perfrun.mjs REPS STORE node|label:binary... Each rep LAUNCHES the lane under perf record, so nothing at the head of a phase is lost,
// and cuts the samples by the [phase-begin]/[phase-end] lines the bench prints (CLOCK_MONOTONIC on both sides). Only the launched process (all its
// threads) is counted. Windows: startup (before the first phase), each phase, between, teardown. Writes result/perfrun-<store>-<lane>-<rep>.script.gz.
import { spawn, spawnSync } from 'node:child_process'
import { createWriteStream } from 'node:fs'
import { createInterface } from 'node:readline'
import { createGzip } from 'node:zlib'
import { once } from 'node:events'
const ROOT = process.env.BENCH_DIR, NODE = process.env.BENCH_NODE || 'node', TREE = process.env.TREE, W = process.env.BENCH_WORK
const HZ = 499
const [reps, store, ...arms] = process.argv.slice(2)
const now = () => Number(process.hrtime.bigint()) / 1e9
for (let rep = 1; rep <= Number(reps); rep += 1) {
  for (const a of arms) {
    const isNode = a === 'node'
    const label = isNode ? 'node' : a.slice(0, a.indexOf(':')), bin = isNode ? null : a.slice(a.indexOf(':') + 1)
    const data = `${W}/perfrun-${store}-${label}-${rep}.data`
    if (store !== 'memory' && spawnSync(NODE, [`${ROOT}/harness/resetdb.mjs`, store], { stdio: 'inherit' }).status !== 0) process.exit(3)
    const cmd = isNode ? [NODE, '--perf-basic-prof', '--interpreted-frames-native-stack', '--import', 'tsx', `packages/fake-server/bench-messaging-${store}/messaging.bench.ts`] : [bin]
    const p = spawn('perf', ['record', '-k', 'CLOCK_MONOTONIC', '-F', String(HZ), isNode ? '--call-graph=fp' : '--call-graph=dwarf,16384', '-o', data, '--', ...cmd], { cwd: TREE, env: { ...process.env, ZAPO_BENCH_STORE: store, ZAPO_BENCH_JSON: '1' }, stdio: ['ignore', 'pipe', 'inherit'] })
    const marks = []
    createInterface({ input: p.stdout }).on('line', (x) => {
      const m = /^\[phase-(begin|end)\] (\S+)/.exec(x)
      if (m) marks.push({ t: now(), kind: m[1], phase: m[2] })
    })
    const [code] = await once(p, 'close')
    const script = spawn('perf', ['script', '-i', data, '-F', 'comm,pid,time,ip,sym,dso', '--no-inline'], { stdio: ['ignore', 'pipe', 'inherit'] })
    const gz = createGzip(), out = createWriteStream(`${W}/result/perfrun-${store}-${label}-${rep}.script.gz`)
    gz.pipe(out)
    let main = null, keep = false, win = null
    const cpu = new Map(), threads = new Map(), order = []
    const windowOf = (t) => {
      let cur = 'startup', seen = 0
      for (const m of marks) {
        if (m.t > t) break
        if (m.kind === 'begin') { cur = m.phase; seen += 1 } else cur = 'between'
      }
      return cur === 'between' && !marks.some((m) => m.t > t && m.kind === 'begin') ? 'teardown' : cur
    }
    const bump = (map, k) => map.set(k, (map.get(k) || 0) + 1)
    for await (const line of createInterface({ input: script.stdout })) {
      const h = /^\s*(\S.*?)\s+(\d+)\s+(\d+\.\d+):/.exec(line)
      if (h) {
        const pid = h[2]
        main ??= pid /* the launched command is the first to be sampled */
        keep = pid === main
        if (keep) {
          win = windowOf(Number(h[3]))
          if (!cpu.has(win)) order.push(win)
          bump(cpu, win); bump(threads, `${win}|${h[1].trim()}`)
          if (!gz.write(`${h[1].trim().replace(/\s+/g, '_')} ${win}\n`)) await once(gz, 'drain')
        }
        continue
      }
      if (keep && !gz.write(`${line}\n`)) await once(gz, 'drain')
    }
    gz.end(); await once(out, 'finish')
    const s = (c) => (c / HZ).toFixed(3)
    let total = 0
    for (const w of order) total += cpu.get(w)
    console.log(`PERFRUN ${store} ${label} rep=${rep} exit=${code} marks=${marks.length} total_cpu_s=${s(total)}`)
    for (const w of order) console.log(`WINDOW ${store} ${label} rep=${rep} ${w} cpu_s=${s(cpu.get(w))} | ` + [...threads].filter(([k]) => k.startsWith(`${w}|`)).sort((x, y) => y[1] - x[1]).slice(0, 5).map(([k, c]) => `${k.split('|')[1]}=${s(c)}`).join(' '))
    spawnSync('rm', ['-f', data])
  }
}
