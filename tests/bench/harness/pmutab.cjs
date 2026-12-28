// pmutab.cjs <PMUSTAT lines of every job>: per message, marginal between the two sizes, paired inside one job and rep.
const lines = require('fs').readFileSync(process.argv[2], 'utf8').split('\n')
const d = {}, sizes = new Set(), running = {}
for (const l of lines) {
  if (l.startsWith('PMUCPU')) console.log(l)
  const m = l.match(/^PMUSTAT job=(\S+) arm=(\S+) msgs=(\d+) rep=(\d+) exit=(\d+) event=(\S+) value=(\S+) running=(\S*)/)
  if (!m) continue
  const [, job, arm, msgs, rep, exit, ev, value, pct] = m
  if (exit !== '0' || !/^[0-9.]+$/.test(value)) continue
  sizes.add(Number(msgs)); ((((d[ev] ??= {})[arm] ??= {})[`${job}.${rep}`]) ??= {})[msgs] = Number(value)
  if (pct) (running[ev] ??= []).push(Number(pct))
}
const [lo, hi] = [...sizes].sort((a, b) => a - b)
const med = (a) => { const s = [...a].sort((x, y) => x - y), n = s.length; return n % 2 ? s[n >> 1] : (s[n / 2 - 1] + s[n / 2]) / 2 }
const res = {}
for (const [ev, byArm] of Object.entries(d)) for (const [arm, byRun] of Object.entries(byArm)) {
  const per = Object.values(byRun).filter((x) => lo in x && hi in x).map((x) => (x[hi] - x[lo]) / (hi - lo))
  if (per.length) (res[ev] ??= {})[arm] = { med: med(per), min: Math.min(...per), max: Math.max(...per), n: per.length }
}
console.log(`PMUTAB per message, marginal ${lo}->${hi}: event | arm median [min, max] n | ... | first/node`)
for (const [ev, r] of Object.entries(res)) {
  const arms = Object.keys(r).sort((a) => (a === 'node' ? 1 : -1))
  const unit = ev.endsWith('/task-clock') ? 'ms' : 'count'
  console.log(`PMUTAB ${ev} (${unit}, counter running ${running[ev] ? med(running[ev]).toFixed(0) : '?'}%) | ${arms.map((a) => `${a} ${r[a].med.toPrecision(4)} [${r[a].min.toPrecision(3)}, ${r[a].max.toPrecision(3)}] n=${r[a].n}`).join(' | ')}${r.node ? ` | ${arms[0]}/node ${(r[arms[0]].med / r.node.med).toFixed(2)}` : ''}`)
}
for (const store of new Set(Object.keys(res).map((e) => e.split('/')[0]))) for (const [i, c, name] of [['instructions', 'cycles', 'IPC'], ['instructions:u', 'cycles:u', 'IPC user']].map(([a, b, n]) => [`${store}/${a}`, `${store}/${b}`, `${store} ${n}`])) if (res[i] && res[c]) console.log(`PMUTAB ${name}: ${Object.keys(res[i]).map((a) => `${a} ${(res[i][a].med / res[c][a].med).toFixed(2)}`).join(', ')}`)
