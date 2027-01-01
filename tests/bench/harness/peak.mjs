// LAB (viewlayout): peak.mjs STORE REPS BIN (built with the [peak] line in scr_cycle.c): at which phase the resident peak is reached, and whether it
// rose inside a pass (the collector's lists) or between passes (allocation while dead nodes wait). One binary, SCR_CYCLE_IDLE_PACE by arm.
import { spawn, spawnSync } from 'node:child_process'
const [store, reps, bin] = process.argv.slice(2), TREE = process.env.TREE
const ARMS = ['64', '48', '40', '32']
const now = () => Number(process.hrtime.bigint() / 1000n)
function lane(pace) {
  if (spawnSync(process.env.BENCH_NODE || 'node', [`${process.env.BENCH_DIR}/harness/resetdb.mjs`, store], { stdio: 'inherit' }).status !== 0) process.exit(3)
  return new Promise((end) => {
    const env = { ...process.env, ZAPO_BENCH_STORE: store, ZAPO_BENCH_JSON: '1', SCR_CYCLE_IDLE_PACE: pace, SCR_LAB_PEAK: '1' }
    delete env.ZAPO_BENCH_MESSAGES
    const p = spawn(bin, [], { cwd: TREE, env, stdio: ['ignore', 'pipe', 'pipe'] })
    const passes = [], marks = []
    let o = '', e = '', tail = ''
    p.stdout.on('data', (d) => {
      o += d
      const l = o.split('\n'); o = l.pop()
      for (const x of l) { const m = /^\[phase-(begin|end)\] (\w+)/.exec(x); if (m) marks.push({ t: now(), w: m[1], ph: m[2] }) }
    })
    p.stderr.on('data', (d) => {
      e += d
      const l = e.split('\n'); e = l.pop()
      for (const x of l) {
        const m = /^\[peak\] (\w) t=(\d+) visits=(\d+) freed=(\d+) live=(\d+) nroots=(\d+) caps=(\d+),(\d+),(\d+) hwm=(\d+) rss=(\d+)/.exec(x)
        if (!m) { tail = (tail + x + '\n').slice(-400); continue }
        const [, k, t, visits, freed, live, nroots, roots, wl, white, hwm, rss] = m
        passes.push({ k, t: +t, visits: +visits, freed: +freed, live: +live, nroots: +nroots, roots: +roots, wl: +wl, white: +white, hwm: +hwm, rss: +rss })
      }
    })
    p.on('close', (code) => end({ code, passes, marks, tail }))
  })
}
const where = (marks, t) => {
  let s = 'setup'
  for (const m of marks) { if (m.t > t) break; s = m.w === 'begin' ? m.ph : `after_${m.ph}` }
  return s
}
const med = (v) => { const s = [...v].sort((x, y) => x - y), h = s.length >> 1; return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2 }
const got = {}
for (let r = 0; r < Number(reps); r++) for (const pace of r % 2 ? [...ARMS].reverse() : ARMS) {
  const { code, passes, marks, tail } = await lane(pace)
  if (code !== 0 || !passes.length) { console.log(`PEAKERR p${pace} exit=${code} passes=${passes.length} ${tail}`); continue }
  const top = passes[passes.length - 1].hwm
  let inside = 0, between = 0, prev = passes[0].hwm, begin = null, lastStep = null
  for (const q of passes) {
    const up = q.hwm - prev
    if (q.k === 'b') { between += up; begin = q } else inside += up
    if (up > 0) lastStep = { q, up, kind: q.k === 'b' ? 'between' : 'inside' }
    prev = q.hwm
  }
  const ends = passes.filter((q) => q.k === 'e')
  const max = (k) => Math.max(...passes.map((q) => q[k]))
  const row = { top, atfirst: passes[0].hwm, inside, between, passes: ends.length, freedMax: Math.max(0, ...ends.map((q) => q.freed)), nrootsMax: max('nroots'), liveMax: max('live'), roots: max('roots'), wl: max('wl'), white: max('white') }
  ;(got[pace] ??= []).push(row)
  console.log(`PEAKRUN p${pace} rep=${r} ${Object.entries(row).map(([k, v]) => `${k}=${v}`).join(' ')} lists_kB=${((row.roots + row.wl + row.white) * 8 / 1024).toFixed(0)} laststep=${lastStep ? `${where(marks, lastStep.q.t)},${lastStep.kind},+${lastStep.up},hwm=${lastStep.q.hwm},freed=${lastStep.q.freed},live=${lastStep.q.live}` : 'none'}`)
}
for (const [pace, v] of Object.entries(got)) console.log(`PEAKTAB p${pace} n=${v.length} ${Object.keys(v[0]).map((k) => `${k}=${med(v.map((x) => x[k]))}`).join(' ')}`)
