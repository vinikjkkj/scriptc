// LAB (viewlayout): mem.mjs STORE LOAD REPS BIN: resident memory of the burst bench under SCR_CYCLE_IDLE_PACE 64, 64 again, 32, 16 (one binary).
// Every 50 ms the parent reads VmRSS and Anonymous of the client; per phase: mean resident while it runs, resident at its end, and the peak so far.
import { spawn, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
const [store, load, reps, bin] = process.argv.slice(2), TREE = process.env.TREE
const ARMS = [['p64', '64'], ['p64b', '64'], ['p48', '48'], ['p40', '40'], ['p32', '32']]
const read = (pid) => {
  try {
    const s = readFileSync(`/proc/${pid}/status`, 'utf8')
    const a = /^Anonymous:\s+(\d+)/m.exec(readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8'))
    return { rss: Number(/^VmRSS:\s+(\d+)/m.exec(s)[1]), hwm: Number(/^VmHWM:\s+(\d+)/m.exec(s)[1]), anon: a ? Number(a[1]) : NaN }
  } catch { return null }
}
function lane(pace) {
  if (store !== 'memory' && spawnSync(process.env.BENCH_NODE || 'node', [`${process.env.BENCH_DIR}/harness/resetdb.mjs`, store], { stdio: 'inherit' }).status !== 0) process.exit(3)
  return new Promise((end) => {
    const env = { ...process.env, ZAPO_BENCH_STORE: store, ZAPO_BENCH_JSON: '1', SCR_CYCLE_IDLE_PACE: pace }
    delete env.ZAPO_BENCH_MESSAGES
    const p = spawn(bin, [], { cwd: TREE, env, stdio: ['ignore', 'pipe', 'pipe'] })
    const out = {}
    let buf = '', cur = null, sum = null, err = '', peak = 0
    const timer = setInterval(() => {
      const v = read(p.pid)
      if (!v) return
      peak = Math.max(peak, v.hwm)
      if (cur) { sum.n++; sum.rss += v.rss; sum.anon += v.anon }
    }, 50)
    p.stderr.on('data', (d) => { err += d })
    p.stdout.on('data', (d) => {
      buf += d
      const l = buf.split('\n'); buf = l.pop()
      for (const x of l) {
        const m = /^\[phase-(begin|end)\] (\w+)/.exec(x)
        if (!m) continue
        const v = read(p.pid)
        if (m[1] === 'begin') { cur = m[2]; sum = { n: 0, rss: 0, anon: 0 }; (out.begin ??= {})[m[2]] = v.hwm } else if (v) {
          peak = Math.max(peak, v.hwm)
          out[m[2]] = { traffic: sum.n ? sum.rss / sum.n : v.rss, trafficAnon: sum.n ? sum.anon / sum.n : v.anon, end: v.rss, endAnon: v.anon, hwm: v.hwm, samples: sum.n }
          cur = null
        }
      }
    })
    p.on('close', (code) => { clearInterval(timer); const begin = out.begin ?? {}; delete out.begin; end({ code, out, begin, peak, err }) })
  })
}
const got = {}
for (let r = 0; r < Number(reps); r++) for (const [a, pace] of r % 2 ? [...ARMS].reverse() : ARMS) {
  const res = await lane(pace)
  console.log(`MEMRAW ${store} ${load} ${a} rep=${r} exit=${res.code} peak=${res.peak} ${Object.entries(res.begin).map(([k, v]) => `begin.${k}=${v}`).join(' ')} ${Object.entries(res.out).map(([k, v]) => `${k}:traffic=${v.traffic.toFixed(0)},tanon=${v.trafficAnon.toFixed(0)},end=${v.end},eanon=${v.endAnon},hwm=${v.hwm},n=${v.samples}`).join(' ')}`)
  if (res.code !== 0) { console.log(`MEMERR ${a} ${res.err.slice(-300)}`); continue }
  ;(got[a] ??= []).push(res)
}
const med = (v) => { const s = [...v].sort((x, y) => x - y), h = s.length >> 1; return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2 }
const rows = [['peak', (x) => x.peak]]
for (const ph of Object.keys(got.p64?.[0]?.out ?? {})) for (const k of ['traffic', 'tanon', 'end', 'eanon']) rows.push([`${ph}.${k}`, (x) => x.out[ph]?.[{ traffic: 'traffic', tanon: 'trafficAnon', end: 'end', eanon: 'endAnon' }[k]]])
for (const [name, f] of rows) {
  const cell = (a) => got[a].map(f)
  const base = med(cell('p64'))
  console.log(`MEMTAB ${store} ${load} ${name} MB p64=${(base / 1024).toFixed(2)} ` + ['p64b', 'p48', 'p40', 'p32'].map((a) => `${a}-p64=${((med(cell(a)) - base) / 1024).toFixed(2)}[${((Math.min(...cell(a)) - base) / 1024).toFixed(2)},${((Math.max(...cell(a)) - base) / 1024).toFixed(2)}]`).join(' '))
}
