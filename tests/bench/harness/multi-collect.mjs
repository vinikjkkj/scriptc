// multi-collect.mjs <dir> (LAB): medians per arm and the paired differences (per rep) against shipped
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
const files = []
const walk = (d) => { for (const n of readdirSync(d)) { const p = join(d, n); statSync(p).isDirectory() ? walk(p) : files.push(p) } }
walk(process.argv[2])
const R = []
for (const f of files) for (const l of readFileSync(f, 'utf8').split('\n')) if (l.startsWith('R n=')) R.push(Object.fromEntries(l.slice(2).split(' ').map((kv) => kv.split('='))))
const med = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 : NaN }
console.log(`runs=${R.length} invalid=${R.filter((r) => r.valid !== '1').length}`)
for (const n of ['1', '5', '20']) for (const dir of ['send', 'recv']) {
  const cell = R.filter((r) => r.n === n && r.dir === dir && r.valid === '1')
  for (const arm of ['shipped', 'shipped2', 'drop0', 'node']) {
    const a = cell.filter((r) => r.arm === arm)
    const m = (k) => med(a.map((r) => +r[k]))
    const pairs = a.map((r) => [r, cell.find((s) => s.arm === 'shipped' && s.rep === r.rep)]).filter((p) => p[1])
    const d = (k) => pairs.map(([r, s]) => +r[k] - +s[k])
    const pct = pairs.map(([r, s]) => 100 * (r.cpuMsg / s.cpuMsg - 1))
    const range = (v, x) => v.length ? `[${Math.min(...v).toFixed(x)},${Math.max(...v).toFixed(x)}]` : '-'
    console.log(`CELL n=${n} ${dir} ${arm} reps=${a.length} cpu-ms-msg=${m('cpuMsg').toFixed(2)} idle-ms-min=${m('idleMsMin').toFixed(0)} rss-traffic-kB=${m('rssTraffic').toFixed(0)} silent=${m('rssSilent').toFixed(0)} peak=${m('peak').toFixed(0)} | vs shipped cpu-pct=${med(pct).toFixed(1)}${range(pct, 1)} traffic-kB=${med(d('rssTraffic')).toFixed(0)}${range(d('rssTraffic'), 0)} silent-kB=${med(d('rssSilent')).toFixed(0)}${range(d('rssSilent'), 0)} peak-kB=${med(d('peak')).toFixed(0)}${range(d('peak'), 0)}`)
  }
}
