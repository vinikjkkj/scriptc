// collect.mjs <dir> (LAB, agentreq): the distributions of every S line under <dir>, real load (gap 0) apart from paced (1000, 5000), 100 ms on its own
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
const files = []
const walk = (d) => { for (const n of readdirSync(d)) { const p = join(d, n); statSync(p).isDirectory() ? walk(p) : files.push(p) } }
walk(process.argv[2])
const S = [], W = [], bad = []
const parse = (t) => Object.fromEntries(t.trim().split(' ').map((kv) => kv.split('=')))
for (const f of files) for (const l of readFileSync(f, 'utf8').split('\n')) {
  if (l.startsWith('S ')) S.push(parse(l.slice(2))); else if (l.startsWith('W ')) W.push(parse(l.slice(2))); else if (/^EXIT /.test(l) && !/^EXIT 0 /.test(l)) bad.push(`${f}: ${l}`)
}
const pop = (s) => s.late !== '0' ? 'late20' : s.gap === '0' ? 'real' : s.gap === '100' ? 'pace100' : 'paced'
const q = (a, x) => a[Math.min(a.length - 1, Math.floor(a.length * x))]
const dist = (a) => { a.sort((x, y) => x - y); return a.length ? `n=${a.length} min=${q(a, 0).toFixed(1)} p10=${q(a, 0.1).toFixed(1)} p50=${q(a, 0.5).toFixed(1)} p90=${q(a, 0.9).toFixed(1)} max=${a.at(-1).toFixed(1)}` : 'n=0' }
const share300 = (s) => 100 * s.cpu300 / s.wall300
const show = (title, rows) => {
  console.log(`${title} share-at-300ms-pct ${dist(rows.map(share300))}`)
  console.log(`${title} max-share-pct      ${dist(rows.map((s) => +s.maxShare))}`)
  console.log(`${title} whole-share-pct    ${dist(rows.map((s) => +s.wall > 0 ? 100 * s.cpu / s.wall : 0))}`)
  console.log(`${title} wall-ms            ${dist(rows.map((s) => +s.wall))}`)
  console.log(`${title} cpu-ms             ${dist(rows.map((s) => +s.cpu))}`)
  console.log(`${title} over-64KB=${rows.filter((s) => +s.bytes > 65536).length}`)
}
console.log(`cells=${W.length} stretches=${S.length} bad=${bad.length}`)
for (const b of bad) console.log(`BAD ${b}`)
for (const p of ['real', 'paced', 'pace100', 'late20']) show(`ALL ${p}`, S.filter((s) => pop(s) === p))
const keys = [...new Set(W.map((w) => `${w.prog} ${w.size} ${w.dir} ${w.gap} ${w.late}`))].sort()
for (const k of keys) {
  const [prog, size, dir, gap, late] = k.split(' ')
  const m = (x) => x.prog === prog && x.size === size && x.dir === dir && x.gap === gap && x.late === late
  const rows = S.filter(m), cells = W.filter(m)
  const reps = [...new Set(cells.map((c) => c.rep))].sort().join(',')
  console.log(`CELL ${prog} size=${size} ${dir} gap=${gap} late=${late} reps=${reps} stretches=${cells.map((c) => c.stretches).join('/')} window-ms=${cells.map((c) => c.windowMs).join('/')} | at300 ${dist(rows.map(share300))} | max ${dist(rows.map((s) => +s.maxShare))} | wall ${dist(rows.map((s) => +s.wall))}`)
}
