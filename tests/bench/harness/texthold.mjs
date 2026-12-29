// texthold.mjs <program> <out-dir> (LAB): ordered as shipped | ordered with SCR_TEXT_DROP=0 | ordered as shipped again | plain | node, on the binaries of earlier runs.
// env: PLAIN_BIN, ORD_BIN, ORD_FILE, LAB_MODE=pace|silence; silence takes ONE arm (LAB_ARM).
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { sample, map, report } from './ordermeas.mjs'
import { textTiers, tierRow } from './holdmeas.mjs'
const [program, out] = process.argv.slice(2)
const ROOT = process.env.BENCH_DIR, NODE = process.env.BENCH_NODE || 'node', TREE = process.env.TREE
const store = program.replace('messaging-', ''), REP = Number(process.env.REP || 1), GAP = Number(process.env.LAB_GAP || 5000)
const SIL = process.env.LAB_MODE === 'silence'
mkdirSync(out, { recursive: true })
// LAB pgoreuse: shipped and shipped2 are the EMITTER-ordered binary, hold is the linker SCRIPT-ordered one
const ARM = { shipped: [process.env.ORD_BIN, {}], hold: [process.env.ORD_BIN_S, {}], shipped2: [process.env.ORD_BIN, {}], plain: [process.env.PLAIN_BIN, {}], node: [null, {}] }
async function run(arm) {
  if (spawnSync(NODE, [`${ROOT}/harness/resetdb.mjs`, store], { stdio: 'inherit' }).status !== 0) process.exit(3)
  const [exe, extra] = ARM[arm]
  const tiered = arm === 'shipped' || arm === 'hold' || arm === 'shipped2'
  const count = SIL ? 12 : GAP >= 30000 ? 10 : 30
  const env = { ...process.env, ...extra, LAB_CHAT: 'est', ZAPO_BENCH_SCENARIOS: 'send_1to1,recv_1to1', ZAPO_BENCH_CONTACTS: '5', ZAPO_BENCH_STORE: store, ZAPO_BENCH_JSON: '1', LAB_IDLE_S: '0', LAB_COUNT: String(count), LAB_AFTER_S: SIL ? '602' : '62', LAB_WARM: '40', LAB_SETTLE_S: '15' }
  const p = arm === 'node' ? spawn(NODE, ['--expose-gc', '--import', 'tsx', `packages/fake-server/bench-messaging-${store}/messaging.bench.ts`], { cwd: TREE, env, stdio: ['ignore', 'pipe', 'pipe'] }) : spawn(exe, [], { cwd: TREE, env, stdio: ['ignore', 'pipe', 'pipe'] })
  const r = { msgs: 0, traffic: [], drops: [], silent: null }
  const tiers = []
  const tag = `${program} ${process.env.LAB_DIR} ${GAP} rep=${REP} ${arm}`
  let timer, tail = '', etail = '', a, seen = 0, pacing = false
  p.stderr.on('data', (d) => { const lines = (etail + d).split('\n'); etail = lines.pop(); for (const l of lines) if (/error|timeout/i.test(l)) console.log(`${l.slice(0, 200)} [${arm}]`) })
  p.stdout.on('data', (d) => {
    const lines = (tail + d).split('\n'); tail = lines.pop()
    for (const l of lines) {
      if (l === '@@T') { seen++; continue }
      const m = /^@@WIN (\w+) (begin|end)/.exec(l)
      if (!m) continue
      if (m[1] === 'pace' && m[2] === 'begin') {
        pacing = true; seen = 0; a = sample(p.pid)
        // a sample every 5 s of traffic: memory by class, and the code pages by tier
        timer = setInterval(() => { r.traffic.push(map(p.pid, exe ?? NODE)); if (tiered) tiers.push(textTiers(p.pid, exe, arm === 'hold' ? process.env.ORD_FILE_S : process.env.ORD_FILE)) }, 5000)
      } else if (m[1] === 'pace' && pacing) {
        pacing = false; clearInterval(timer)
        const b = sample(p.pid)
        Object.assign(r, { msgs: seen, sched: b.sched - a.sched, minflt: b.minflt - a.minflt, majflt: b.majflt - a.majflt, peak: b.hwm })
      } else if (m[1] === 'after' && m[2] === 'begin') {
        const s0 = sample(p.pid)
        for (const t of SIL ? [5, 60, 120, 300, 600] : [60]) setTimeout(() => {
          const now = map(p.pid, exe ?? NODE), tt = tiered ? textTiers(p.pid, exe, arm === 'hold' ? process.env.ORD_FILE_S : process.env.ORD_FILE) : null, s = sample(p.pid)
          if (t === 60) { r.silent = now; r.peak = s.hwm }
          if (SIL) console.log(`SIL ${tag} t=${t}: ${Object.entries(now ?? {}).map(([k, v]) => `${k}=${v}`).join(' ')} cpu-ms=${(s.sched - s0.sched).toFixed(1)} minflt=${s.minflt - s0.minflt} peak-kB=${s.hwm}`)
          if (tt) console.log(`TIERS ${tag} silent${t}: ${tierRow([tt])}`)
        }, t * 1000)
      }
    }
  })
  const code = await new Promise((res) => p.on('exit', (c, s) => res(c ?? s)))
  clearInterval(timer)
  report(tag, r)
  if (tiers.length) console.log(`TIERS ${tag} traffic: ${tierRow(tiers)} samples=${tiers.length}`)
  console.log(`EXIT ${arm}: ${code} msgs=${r.msgs}`)
  if (code !== 0 || r.msgs !== count || (SIL && !r.silent)) process.exitCode = 1
}
if (SIL) await run(process.env.LAB_ARM)
else {
  const four = ['shipped', 'hold', 'shipped2', 'plain']
  const turned = four.map((_, i) => four[(i + REP - 1) % 4])
  for (const a of [...(REP > 4 ? turned.reverse() : turned), ...(REP === 1 ? ['node'] : [])]) await run(a)
}
