// codec-collect.mjs <dir>: paired gains over base per backlog, mean and 95% interval over the repetitions
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
const rows = []
const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { if (e.isDirectory()) walk(join(d, e.name)); else for (const l of readFileSync(join(d, e.name), 'utf8').split('\n')) if (l.startsWith('F {')) rows.push(JSON.parse(l.slice(2))) } }
walk(process.argv[2])
const T = [0, 12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228]
const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length
const med = (a) => { const s = [...a].sort((x, y) => x - y); return (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 }
const ci = (a) => { const m = mean(a), n = a.length, h = n > 1 ? T[n - 1] * Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (n - 1) / n) : NaN; return `${m.toFixed(1)}% [${(m - h).toFixed(1)}, ${(m + h).toFixed(1)}] median ${med(a).toFixed(1)} n=${n}` }
for (const W of [...new Set(rows.map((r) => r.backlog))].sort((a, b) => b - a)) {
  const at = (arm) => new Map(rows.filter((r) => r.backlog === W && r.arm === arm && r.ok && r.rep <= 9).map((r) => [r.rep, r]))
  console.log(`== backlog ${W}`)
  for (const arm of ['base', 'h', 'e', 'base2', 'node']) {
    const v = [...at(arm).values()], all = rows.filter((r) => r.backlog === W && r.arm === arm && r.rep <= 9)
    if (!v.length) { console.log(`${arm}: no valid run of ${all.length}`); continue }
    console.log(`${arm.padEnd(6)} ok ${v.length}/${all.length} cpu ms/frame ${med(v.map((r) => r.cpuMsFrame)).toFixed(3)} frames/s ${med(v.map((r) => r.perS)).toFixed(0)} core ${med(v.map((r) => r.core)).toFixed(2)} peak MB ${med(v.map((r) => r.peakKb / 1024)).toFixed(1)} minflt/frame ${med(v.map((r) => r.minfltPerFrame)).toFixed(2)} delivered ${[...new Set(v.map((r) => r.rx))]} decoded ${[...new Set(v.map((r) => r.enc?.recv_msg))]}`)
  }
  const base = at('base')
  for (const arm of ['h', 'e', 'base2', 'node']) {
    const o = at(arm), k = [...base.keys()].filter((x) => o.has(x))
    if (!k.length) continue
    console.log(`GAIN ${arm} over base, cpu/frame: ${ci(k.map((x) => (1 - o.get(x).cpuMsFrame / base.get(x).cpuMsFrame) * 100))} | peak kB ${med(k.map((x) => o.get(x).peakKb - base.get(x).peakKb)).toFixed(0)}`)
  }
}
