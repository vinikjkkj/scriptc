// margtab.cjs <file with MARGRAW and MARGCPU lines of every pair job>: marginal CPU per message, cand against base, in pairs taken inside one job.
// Two intervals are printed: over all pairs, and over the per-job means (the job as a factor, df = jobs - 1). Quote the wider one.
const lines = require('fs').readFileSync(process.argv[2], 'utf8').split('\n')
const T = [0, 12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179, 2.16, 2.145]
const tOf = (df) => T[df] ?? 2.05
const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length
const sd = (a) => (a.length > 1 ? Math.sqrt(a.reduce((x, y) => x + (y - mean(a)) ** 2, 0) / (a.length - 1)) : NaN)
const med = (a) => { const s = [...a].sort((x, y) => x - y), n = s.length; return n % 2 ? s[n >> 1] : (s[n / 2 - 1] + s[n / 2]) / 2 }
const runs = {}, jobOf = {}
let failed = 0
const held = {}
for (const l of lines) {
  if (l.startsWith('MARGCPU')) { console.log(l); continue }
  const g = l.match(/^MARGMEM (\S+) (\S+) msgs=(\d+) .*hwm_kb=(\d+) anon_kb=(\d+)/)
  if (g) { const k = `${g[2]} msgs=${g[3]} ${g[1]}`; (held[k] ??= []).push([Number(g[4]), Number(g[5])]); continue }
  const m = l.match(/^MARGRAW (\S+) msgs=(\d+) rep=(\d+) exit=(\d+) (.*)/)
  if (!m) continue
  const [, arm, msgs, rep, exit, tail] = m
  if (exit !== '0') { failed += 1; console.log('FAILED RUN', l); continue }
  const kv = Object.fromEntries(tail.split(' ').map((x) => x.split('=')))
  jobOf[rep] = kv.job ?? '1'
  for (const [phase, v] of Object.entries(kv)) if (phase !== 'job' && phase !== 'setup') (((runs[phase] ??= {})[arm] ??= {})[rep] ??= {})[msgs] = Number(v)
}
for (const [phase, byArm] of Object.entries(runs)) {
  const marg = {}
  for (const [arm, reps] of Object.entries(byArm)) for (const [rep, bySize] of Object.entries(reps)) {
    const s = Object.keys(bySize).map(Number).sort((a, b) => a - b)
    if (s.length > 1) (marg[arm] ??= {})[rep] = ((bySize[s.at(-1)] - bySize[s[0]]) / (s.at(-1) - s[0])) * 1e6
  }
  for (const arm of Object.keys(marg)) console.log(`MARGTAB ${phase} ${arm} n=${Object.keys(marg[arm]).length} us/msg mean=${mean(Object.values(marg[arm])).toFixed(0)} sd=${sd(Object.values(marg[arm])).toFixed(0)}`)
  if (marg.node) for (const arm of ['base', 'cand']) {
    if (!marg[arm]) continue
    const common = Object.keys(marg.node).filter((r) => r in marg[arm])
    if (common.length < 2) continue
    const d = common.map((r) => marg[arm][r] - marg.node[r]), ours = med(common.map((r) => marg[arm][r])), node = med(common.map((r) => marg.node[r]))
    const h = (tOf(d.length - 1) * sd(d)) / Math.sqrt(d.length)
    console.log(`MARGNODE ${phase} ${arm === 'base' ? 'main' : 'main2'} median us/msg ours=${ours.toFixed(0)} node=${node.toFixed(0)} ratio=${(ours / node).toFixed(2)} excess mean=${mean(d).toFixed(0)} CI95 [${(mean(d) - h).toFixed(0)}, ${(mean(d) + h).toFixed(0)}] pairs=${d.length}`)
  }
  for (const other of ['base2', 'loop', 'pool', 'io']) {
  if (!marg.base || !marg[other]) continue
  const pairs = Object.keys(marg.base).filter((r) => r in marg[other])
  if (pairs.length < 2) { console.log(`MARGTAB ${phase} fewer than 2 pairs`); continue }
  const d = pairs.map((r) => marg[other][r] - marg.base[r]), base = mean(pairs.map((r) => marg.base[r]))
  const pct = (x) => ((100 * x) / base).toFixed(1)
  const ci = (v) => { const h = (tOf(v.length - 1) * sd(v)) / Math.sqrt(v.length); return `[${pct(mean(v) - h)}, ${pct(mean(v) + h)}]` }
  const byJob = {}
  pairs.forEach((r, i) => (byJob[jobOf[r]] ??= []).push(d[i]))
  const jobs = Object.values(byJob).map(mean)
  console.log(`MARGTAB ${phase} DIFF ${other}-base ${pct(mean(d))}% median ${pct(med(d))}% pairs=${d.length} CI95 ${ci(d)} | jobs=${jobs.length}${jobs.length > 1 ? ` CI95 ${ci(jobs)}; per job ${Object.entries(byJob).map(([j, v]) => `${j}:${pct(mean(v))}%`).join(' ')}` : ''}`)
  }
}
for (const k of Object.keys(held).sort()) console.log(`MARGMEMTAB ${k} n=${held[k].length} hwm_kb median=${med(held[k].map((x) => x[0]))} anon_kb median=${med(held[k].map((x) => x[1]))}`)
if (failed) { console.log(`MARGTAB ${failed} run(s) failed`); process.exit(1) }
