// t2-collect.mjs <dir> (LAB, agentreq): paired gain over main per repetition, mean [95% t] and median
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
const rows = []
const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { if (e.isDirectory()) walk(join(d, e.name)); else for (const l of readFileSync(join(d, e.name), 'utf8').split('\n')) if (l.startsWith('F {')) rows.push(JSON.parse(l.slice(2))) } }
walk(process.argv[2])
const T = [0, 12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262]
const med = (a) => { const s = [...a].sort((x, y) => x - y); return (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 }
const ci = (a) => { const n = a.length, m = a.reduce((s, x) => s + x, 0) / n, h = T[n - 1] * Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (n - 1) / n); return `${m.toFixed(1)}% [${(m - h).toFixed(1)}, ${(m + h).toFixed(1)}] median ${med(a).toFixed(1)} n=${n}` }
const at = (arm) => new Map(rows.filter((r) => r.arm === arm && r.ok).map((r) => [r.rep, r]))
for (const arm of ['base', 't', 'h', 'base2']) {
  const v = [...at(arm).values()]
  if (!v.length) { console.log(`${arm}: no valid run`); continue }
  console.log(`ROW ${arm.padEnd(5)} ok ${v.length}/${rows.filter((r) => r.arm === arm).length} cpu ms/frame ${med(v.map((r) => r.cpuMsFrame)).toFixed(3)} peak MB ${med(v.map((r) => r.peakKb / 1024)).toFixed(1)} delivered ${[...new Set(v.map((r) => r.rx))]} decoded ${[...new Set(v.map((r) => r.enc?.recv_msg))]} | ${[...new Set(v.map((r) => (r.lab || '').replace(/(enc|dec)=\d+ /g, '')))].join(' / ')}`)
}
const base = at('base')
for (const arm of ['t', 'h', 'base2']) {
  const o = at(arm), k = [...base.keys()].filter((x) => o.has(x))
  console.log(`GAIN ${arm} over main, cpu/frame: ${ci(k.map((x) => (1 - o.get(x).cpuMsFrame / base.get(x).cpuMsFrame) * 100))} | each ${k.map((x) => ((1 - o.get(x).cpuMsFrame / base.get(x).cpuMsFrame) * 100).toFixed(1)).join(' ')}`)
}
