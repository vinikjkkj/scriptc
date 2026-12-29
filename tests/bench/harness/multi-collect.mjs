// multi-collect.mjs <dir> (LAB): per cell and arm; the cleanup poller priced by the pairs on|off of one job
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
const files = []
const walk = (d) => { for (const n of readdirSync(d)) { const p = join(d, n); statSync(p).isDirectory() ? walk(p) : files.push(p) } }
walk(process.argv[2])
const R = [], C = []
for (const f of files) for (const l of readFileSync(f, 'utf8').split('\n')) {
  if (l.startsWith('R n=') && f.includes('many-res-time-')) R.push(Object.fromEntries(l.slice(2).split(' ').map((kv) => kv.split('='))))
  if (l.startsWith('C {') && f.includes('many-res-count-')) C.push(JSON.parse(l.slice(2)))
}
const med = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 : NaN }
const f = (a, d = 2) => a.length ? `${med(a).toFixed(d)} [${Math.min(...a).toFixed(d)},${Math.max(...a).toFixed(d)}]` : '-'
const cells = ['1x5', '20x1', '20x5']
const bg = (r) => r.idleMs / r.idleS // ms of CPU per second of silence
console.log(`timed=${R.length} invalid=${R.filter((r) => r.valid !== '1').length} warmLate=${R.filter((r) => r.warmLate === '1').length} counted=${C.length}`)
for (const dir of ['send', 'recv']) for (const c of cells) {
  const cell = R.filter((r) => `${r.n}x${r.peers}` === c && r.dir === dir && r.valid === '1')
  for (const arm of ['shipped', 'off', 'node', 'nodeoff']) {
    const a = cell.filter((r) => r.arm === arm)
    console.log(`CELL ${dir} ${c} ${arm} reps=${a.length} total-ms-msg ${f(a.map((r) => +r.cpuMsg))} | silence-ms-s ${f(a.map(bg))} | message-ms ${f(a.map((r) => r.cpuMsg - bg(r)))} | minflt-msg ${f(a.map((r) => +r.minfltMsg), 0)} silence-minflt-s ${f(a.map((r) => r.idleMinflt / r.idleS), 0)} | first-interval-ms ${f(a.map((r) => +r.firstMs), 0)} over ${f(a.map((r) => +r.firstS), 0)} s | rss-kB ${f(a.map((r) => +r.rssTraffic), 0)} peak ${f(a.map((r) => +r.peak), 0)}`)
  }
  const n = +c.split('x')[0]
  for (const [on, off] of [['shipped', 'off'], ['node', 'nodeoff']]) {
    const pairs = cell.filter((r) => r.arm === on).map((r) => [r, cell.find((s) => s.arm === off && s.rep === r.rep)]).filter((p) => p[1])
    const pass = pairs.map(([x, y]) => (bg(x) - bg(y)) * 60 / n) // one pass a session a minute
    const first = pairs.map(([x, y]) => x.firstMs - y.firstMs * x.firstS / y.firstS)
    console.log(`PASS ${dir} ${c} ${on} pairs=${pairs.length} ms-per-pass-in-silence ${f(pass)} ms-per-DELETE ${f(pass.map((v) => v / 6))} | total-ms-msg on-off ${f(pairs.map(([x, y]) => x.cpuMsg - y.cpuMsg))} | first-interval on-off ms (all ${n} sessions) ${f(first, 0)}`)
  }
}
for (const dir of ['send', 'recv']) for (const c of cells) for (const arm of ['shipped', 'off', 'node', 'nodeoff']) {
  const x = C.find((v) => `${v.n}x${v.peers}` === c && v.dir === dir && v.arm === arm)
  if (!x) continue
  const sum = (o) => Object.values(o).reduce((s, v) => s + v[0], 0)
  console.log(`COUNT ${dir} ${c} ${arm}: statements window/msg ${(sum(x.kinds) / x.msgs).toFixed(2)} silence ${sum(x.idleKinds)} in ${x.idleS.toFixed(0)} s, first interval ${sum(x.firstKinds)} | minflt window ${x.minflt} silence ${x.idleMinflt} | silence lines ${JSON.stringify(x.idleLines)} window lines ${JSON.stringify(x.winLines)}`)
}
