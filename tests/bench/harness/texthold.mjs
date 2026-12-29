// texthold.mjs <program> <out-dir> (LAB): ordered as shipped | with the shim passing through | with the shim keeping the top tier | as shipped again.
// env: ORD_BIN, ORD_FILE, SHIM_SO, LAB_MODE=pace|silence|notraffic|count; silence and notraffic take ONE arm (LAB_ARM).
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { sample, map, report } from './ordermeas.mjs'
import { textTiers, tierRow, topRange, trace, countLine } from './holdmeas.mjs'
const [program, out] = process.argv.slice(2)
const ROOT = process.env.BENCH_DIR, NODE = process.env.BENCH_NODE || 'node', TREE = process.env.TREE
const store = program.replace('messaging-', ''), REP = Number(process.env.REP || 1), GAP = Number(process.env.LAB_GAP || 5000)
const SIL = process.env.LAB_MODE === 'silence', NONE = process.env.LAB_MODE === 'notraffic', COUNT = process.env.LAB_MODE === 'count'
mkdirSync(out, { recursive: true })
const MARK = `${out}/armed`
const SHIM = { LD_PRELOAD: process.env.SHIM_SO, SHIM_MARK: MARK, ...topRange(process.env.ORD_BIN, process.env.ORD_FILE) }
const ARM = { shipped: {}, pass: { ...SHIM, SHIM_PASS: '1' }, middle: SHIM, shipped2: {} }
async function run(arm) {
  if (spawnSync(NODE, [`${ROOT}/harness/resetdb.mjs`, store], { stdio: 'inherit' }).status !== 0) process.exit(3)
  const exe = process.env.ORD_BIN, extra = ARM[arm], tiered = true
  rmSync(MARK, { force: true })
  const count = NONE ? 0 : SIL ? 12 : GAP >= 30000 ? 10 : 30
  const env = { ...process.env, ...extra, LAB_CHAT: 'est', ZAPO_BENCH_SCENARIOS: 'send_1to1,recv_1to1', ZAPO_BENCH_CONTACTS: '5', ZAPO_BENCH_STORE: store, ZAPO_BENCH_JSON: '1', LAB_IDLE_S: '0', LAB_COUNT: String(count), LAB_AFTER_S: SIL || NONE ? '602' : '62', LAB_WARM: NONE ? '0' : '40', LAB_SETTLE_S: NONE ? '0' : '15', ...(NONE ? { LAB_CHAT: 'first', LAB_WIN_S: '0' } : {}) }
  const p = spawn(exe, [], { cwd: TREE, env, stdio: ['ignore', 'pipe', 'pipe'] })
  let traced = null, from = 0, counted = null
  const r = { msgs: 0, traffic: [], drops: [], silent: null }
  const tiers = []
  const tag = `${program} ${process.env.LAB_DIR} ${GAP} rep=${REP} ${arm}`
  let timer, tail = '', etail = '', a, seen = 0, pacing = false
  p.stderr.on('data', (d) => { const lines = (etail + d).split('\n'); etail = lines.pop(); for (const l of lines) if (/error|timeout|^SHIM/i.test(l)) console.log(`${l.slice(0, 200)} [${arm}]`) })
  p.stdout.on('data', (d) => {
    const lines = (tail + d).split('\n'); tail = lines.pop()
    for (const l of lines) {
      if (l === '@@T') { seen++; continue }
      const m = /^@@WIN (\w+) (begin|end)/.exec(l)
      if (!m) continue
      if (m[1] === 'pace' && m[2] === 'begin') {
        writeFileSync(MARK, '') // the same moment in every arm: session open, warm-up over
        if (COUNT) traced = trace(p.pid, exe, out, 145, () => { from = seen }).then((c) => { counted = seen - from; return c })
        pacing = true; seen = 0; a = sample(p.pid)
        // a sample every 5 s of traffic: memory by class, and the code pages by tier
        timer = setInterval(() => { r.traffic.push(map(p.pid, exe)); if (tiered) tiers.push(textTiers(p.pid, exe, process.env.ORD_FILE)) }, 5000)
      } else if (m[1] === 'pace' && pacing) {
        pacing = false; clearInterval(timer)
        const b = sample(p.pid)
        Object.assign(r, { msgs: seen, sched: b.sched - a.sched, minflt: b.minflt - a.minflt, majflt: b.majflt - a.majflt, peak: b.hwm })
      } else if (m[1] === 'after' && m[2] === 'begin') {
        const s0 = sample(p.pid)
        for (const t of SIL || NONE ? [5, 60, 120, 300, 600] : [60]) setTimeout(() => {
          const now = map(p.pid, exe), tt = tiered ? textTiers(p.pid, exe, process.env.ORD_FILE) : null, s = sample(p.pid)
          if (t === 60) { r.silent = now; r.peak = s.hwm }
          if (SIL || NONE) console.log(`SIL ${tag} t=${t}: ${Object.entries(now ?? {}).map(([k, v]) => `${k}=${v}`).join(' ')} cpu-ms=${(s.sched - s0.sched).toFixed(1)} minflt=${s.minflt - s0.minflt} peak-kB=${s.hwm}`)
          if (tt) console.log(`TIERS ${tag} silent${t}: ${tierRow([tt])}`)
        }, t * 1000)
      }
    }
  })
  const code = await new Promise((res) => p.on('exit', (c, s) => res(c ?? s)))
  clearInterval(timer)
  if (traced) countLine(tag, await traced, counted)
  report(tag, r)
  if (tiers.length) console.log(`TIERS ${tag} traffic: ${tierRow(tiers)} samples=${tiers.length}`)
  console.log(`EXIT ${arm}: ${code} msgs=${r.msgs}`)
  if (code !== 0 || r.msgs !== count || ((SIL || NONE) && !r.silent)) process.exitCode = 1
}
if (SIL || NONE) await run(process.env.LAB_ARM)
else {
  const four = COUNT ? ['shipped', 'pass', 'middle'] : ['shipped', 'pass', 'middle', 'shipped2']
  const turned = four.map((_, i) => four[(i + REP - 1) % four.length])
  for (const a of REP > 4 ? turned.reverse() : turned) await run(a)
}
