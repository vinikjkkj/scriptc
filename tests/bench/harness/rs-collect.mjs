// rs-collect.mjs <dir> (LAB, agentreq): per point, ours / Node per repetition (ours = mean of its two arms), A/A first
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
const R = []
const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { if (e.isDirectory()) walk(join(d, e.name)); else for (const l of readFileSync(join(d, e.name), 'utf8').split('\n')) if (l.startsWith('R {')) R.push(JSON.parse(l.slice(2))) } }
walk(process.argv[2])
const T = [0, 12.706, 4.303, 3.182, 2.776, 2.571]
const med = (a) => { const s = [...a].sort((x, y) => x - y); return (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 }
const ci = (a) => { const n = a.length, m = a.reduce((s, x) => s + x, 0) / n, h = n > 1 ? T[n - 1] * Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (n - 1) / n) : NaN; return `${m.toFixed(3)} [${(m - h).toFixed(3)}, ${(m + h).toFixed(3)}]` }
const at = {}
for (const r of R) {
  if (!r.ok) { console.log(`BAD ${r.program} rep=${r.rep} ${r.arm}`); continue }
  const start = {}
  for (const x of r.rows) {
    if (x.t === 'start') start[x.phase] = x.s
    if (x.t !== 'p') continue
    const s0 = start[x.phase], key = `${x.phase} ${x.k}`
    const v = { cpu: x.s.cpu - s0.cpu, cpuS: x.s.cpu, wall: x.s.wall - s0.wall, age: x.s.age, rss: x.s.rss, hwm: x.s.hwm, core: (x.s.cpu - s0.cpu) / (x.s.wall - s0.wall), ticks: x.s.ticks - x.s.cpu }
    ;((at[key] ??= {})[r.rep] ??= {})[r.arm] = v
  }
  console.log(`FRAMES ${r.program} rep=${r.rep} ${r.arm} ${r.rows.filter((x) => x.t === 'done').map((d) => `${d.phase}: pushed=${d.pushed} receipts=${d.rx} decoded=${d.enc}`).join(' ')}`)
}
const keys = Object.keys(at).sort((a, b) => a.split(' ')[0].localeCompare(b.split(' ')[0]) || Number(a.split(' ')[1]) - Number(b.split(' ')[1]))
let prev = null
for (const key of keys) {
  const reps = Object.keys(at[key]).filter((r) => at[key][r].ours && at[key][r].ours2 && at[key][r].node)
  if (!reps.length) continue
  const [ph, k] = key.split(' ')
  const ours = (r, m) => (at[key][r].ours[m] + at[key][r].ours2[m]) / 2, node = (r, m) => at[key][r].node[m]
  console.log(`== phase ${ph} at ${k} receipts, n=${reps.length}`)
  for (const [m, label] of [['cpu', 'cpu ms, start-up apart'], ['cpuS', 'cpu ms, WITH start-up'], ['wall', 'wall ms, start-up apart'], ['age', 'process age ms'], ['rss', 'resident kB'], ['hwm', 'peak kB']]) {
    if (ph === 'B' && (m === 'cpuS' || m === 'age')) continue
    console.log(`P ${ph} ${k} | ${label} | ours ${med(reps.map((r) => ours(r, m))).toFixed(1)} node ${med(reps.map((r) => node(r, m))).toFixed(1)} | A/A ${ci(reps.map((r) => at[key][r].ours2[m] / at[key][r].ours[m]))} | ours/node ${ci(reps.map((r) => ours(r, m) / node(r, m)))} median ${med(reps.map((r) => ours(r, m) / node(r, m))).toFixed(3)} each ${reps.map((r) => (ours(r, m) / node(r, m)).toFixed(2)).join(' ')}`)
  }
  console.log(`P ${ph} ${k} | cores | ours ${med(reps.map((r) => ours(r, 'core'))).toFixed(2)} node ${med(reps.map((r) => node(r, 'core'))).toFixed(2)} | ticks-minus-threads ms ours ${med(reps.map((r) => ours(r, 'ticks'))).toFixed(0)} node ${med(reps.map((r) => node(r, 'ticks'))).toFixed(0)}`)
  if (prev && prev.split(' ')[0] === ph) {
    const j = reps.filter((r) => at[prev][r]?.ours && at[prev][r]?.ours2 && at[prev][r]?.node)
    const d = (r) => ((ours(r, 'cpu') - (at[prev][r].ours.cpu + at[prev][r].ours2.cpu) / 2) / (node(r, 'cpu') - at[prev][r].node.cpu))
    console.log(`P ${ph} ${k} | cpu of the frames ${prev.split(' ')[1]}..${k} only | ours/node ${ci(j.map(d))} median ${med(j.map(d)).toFixed(3)}`)
  }
  const pl = at[key]['1']
  if (pl?.plant && pl.ours) console.log(`P ${ph} ${k} | planted loop rep 1 | plant ${pl.plant.cpu.toFixed(1)} ms against ours ${((pl.ours.cpu + pl.ours2.cpu) / 2).toFixed(1)}`)
  prev = key
}
