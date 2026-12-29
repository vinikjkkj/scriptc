// flood-collect.mjs <dir>: one table per cell from the F lines
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
const rows = []
const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { if (e.isDirectory()) walk(join(d, e.name)); else for (const l of readFileSync(join(d, e.name), 'utf8').split('\n')) if (l.startsWith('F {')) { const r = JSON.parse(l.slice(2)); if (r.rep <= 5) rows.push(r) } } }
walk(process.argv[2])
const med = (a) => { const s = a.filter((x) => Number.isFinite(x)).sort((x, y) => x - y); return s.length ? (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 : NaN }
const f = (x, d = 2) => Number.isFinite(x) ? x.toFixed(d) : '-'
const cells = new Map()
for (const r of rows) { const k = `${r.program} size=${r.size} W=${r.backlog} ${r.arm}`; (cells.get(k) ?? cells.set(k, []).get(k)).push(r) }
console.log('cell | ok/n | frames/s | cpu ms/frame | core | sys share | minflt/s | peak MB | server core | ahead | blocked | qfull | drops | stmt/frame | in flight | max | exec ms | conn gap ms | deadlocks')
for (const k of [...cells.keys()].sort()) {
  const all = cells.get(k), v = all.filter((r) => r.ok), u = v.length ? v : all
  const m = (g) => med(u.map(g))
  console.log([k, `${v.length}/${all.length}`, f(m((r) => r.perS), 0), f(m((r) => r.cpuMsFrame), 3), f(m((r) => r.core)), f(m((r) => r.sysShare)), f(m((r) => r.minfltPerS), 0), f(m((r) => r.peakKb / 1024), 0), f(m((r) => r.serverCore)), f(m((r) => r.aheadMean), 0), f(m((r) => r.blockedShare)), all.map((r) => r.queueFull).join(','), f(m((r) => r.drops), 0), f(m((r) => r.db?.stmtPerFrame)), f(m((r) => r.db?.inFlight)), f(m((r) => r.db?.maxInFlight), 0), f(m((r) => r.db?.execMs), 3), f(m((r) => r.db?.gapP50Ms), 3), all.map((r) => r.db?.deadlocks ?? '-').join(',')].join(' | '))
}
for (const r of rows) if (r.enc || r.tags) console.log(`ENC ${r.program} size=${r.size} W=${r.backlog} rep=${r.rep} ${r.arm} rx=${r.rx} enc=${JSON.stringify(r.enc)}${r.tags ? ' tags=' + JSON.stringify(r.tags) : ''}`)
// paired per rep: ours-quiet and ours-aa against ours, CPU ms a frame and frames a second
for (const arm of ['ours-quiet', 'ours-aa']) for (const key of new Set(rows.map((r) => `${r.program}|${r.size}|${r.backlog}`))) {
  const of = (a) => new Map(rows.filter((r) => r.ok && r.arm === a && `${r.program}|${r.size}|${r.backlog}` === key).map((r) => [r.rep, r]))
  const base = of('ours'), other = of(arm)
  for (const [name, g] of [['cpu ms/frame', (r) => r.cpuMsFrame], ['frames/s', (r) => r.perS], ['minflt/s', (r) => r.minfltPerS], ['peak kB', (r) => r.peakKb]]) {
    const d = [...base].filter(([k]) => other.has(k)).map(([k, b]) => (g(other.get(k)) / g(b) - 1) * 100).sort((x, y) => x - y)
    if (d.length) console.log(`PAIRED ${key} ${arm} vs ours ${name}: median ${med(d).toFixed(1)}% [${d[0].toFixed(1)}, ${d.at(-1).toFixed(1)}] n=${d.length}`)
  }
}
