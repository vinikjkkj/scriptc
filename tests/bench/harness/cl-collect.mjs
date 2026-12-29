// cl-collect.mjs <dir> (LAB, agentreq): per cell, medians per arm and the paired ratios over the repetitions (95% t)
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
const cells = {}
const put = (cell, rep, arm, k, v) => (((cells[cell] ??= {})[arm] ??= {})[rep] ??= {})[k] = v
const bad = []
const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { if (e.isDirectory()) walk(join(d, e.name)); else for (const l of readFileSync(join(d, e.name), 'utf8').split('\n')) line(l) } }
function line(l) {
  let m
  if ((m = /^(CELL|TRAFFIC|SILENT60) (\S+) (send|recv) (\d+) rep=(\d+) (\w+): (.*)/.exec(l))) {
    const [, kind, , dir, gap, rep, a, rest] = m, arm = { plain: 'c', ordered: 'llvm', plain2: 'c2' }[a] ?? a, cell = `${dir} ${gap / 1000}s`
    const num = (k) => { const x = new RegExp(`${k}=([\\d.]+)`).exec(rest); return x ? Number(x[1]) : undefined }
    if (kind === 'CELL') { put(cell, rep, arm, 'cpu', num('cpu-ms-per-msg')); put(cell, rep, arm, 'peak', num('peak-kB')); put(cell, rep, arm, 'msgs', num('msgs')) }
    else put(cell, rep, arm, kind === 'TRAFFIC' ? 'traffic' : 'silent', num('total'))
  } else if (l.startsWith('F {')) {
    const r = JSON.parse(l.slice(2))
    if (!r.ok) { bad.push(`backlog rep=${r.rep} ${r.arm}`); return }
    put('backlog 2000', r.rep, r.arm, 'cpu', r.cpuMsFrame); put('backlog 2000', r.rep, r.arm, 'peak', r.peakKb); put('backlog 2000', r.rep, r.arm, 'msgs', r.rx); put('backlog 2000', r.rep, r.arm, 'decoded', r.enc?.recv_msg)
  } else if (/^(EXIT|INVALID)/.test(l) && !/: 0 msgs=|^EXIT \w+: 0 /.test(l)) bad.push(l.slice(0, 160))
  else if ((m = /^EXIT .*delivered=(\d+) first-contact=(\d+)/.exec(l)) && m[2] !== '0') bad.push(l.slice(0, 160))
}
walk(process.argv[2])
const T = [0, 12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228]
const med = (a) => { const s = [...a].sort((x, y) => x - y); return (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 }
const ci = (a) => { const n = a.length, m = a.reduce((s, x) => s + x, 0) / n, h = n > 1 ? T[n - 1] * Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (n - 1) / n) : NaN; return `${m.toFixed(3)} [${(m - h).toFixed(3)}, ${(m + h).toFixed(3)}] n=${n}` }
for (const [cell, arms] of Object.entries(cells).sort()) {
  console.log(`== ${cell}`)
  for (const k of ['cpu', 'traffic', 'silent', 'peak', 'msgs', 'decoded']) {
    const val = (arm) => Object.entries(arms[arm] ?? {}).filter(([, v]) => v[k] !== undefined)
    if (!val('c').length) continue
    const show = ['c', 'llvm', 'node', 'c2', 'plant'].filter((a) => val(a).length).map((a) => `${a}=${+med(val(a).map(([, v]) => v[k])).toFixed(3)}`).join(' | ')
    if (k === 'msgs' || k === 'decoded') { console.log(`${k.padEnd(7)} ${show} | distinct ${[...new Set(['c', 'llvm', 'node', 'c2'].flatMap((a) => val(a).map(([, v]) => v[k])))].join(',')}`); continue }
    const at = (arm, r) => arms[arm]?.[r]?.[k]
    const reps = Object.keys(arms.c).filter((r) => at('c', r) !== undefined && at('llvm', r) !== undefined && at('c2', r) !== undefined)
    const cm = (r) => (at('c', r) + at('c2', r)) / 2
    let out = `${k.padEnd(7)} ${show}`
    if (reps.length) out += ` || llvm/C ${ci(reps.map((r) => at('llvm', r) / cm(r)))} | A/A ${ci(reps.map((r) => at('c2', r) / at('c', r)))}`
    const nr = reps.filter((r) => at('node', r) !== undefined)
    if (nr.length) out += ` | llvm/node ${med(nr.map((r) => at('llvm', r) / at('node', r))).toFixed(2)} C/node ${med(nr.map((r) => cm(r) / at('node', r))).toFixed(2)}`
    if (at('plant', '1') !== undefined && at('c', '1') !== undefined) out += ` | plant-C rep1 ${(at('plant', '1') - cm('1')).toFixed(3)}`
    console.log(out)
  }
}
console.log(bad.length ? `BAD ${bad.length}\n${bad.join('\n')}` : 'BAD 0')
