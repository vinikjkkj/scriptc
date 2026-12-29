// order.mjs <program> <out-dir> (LAB): one paced cell of a messaging bench, arms plain | ordered | plain2 | node on one machine. env: PLAIN_BIN, ORD_BIN.
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { sample, map, faults, drop, report } from './ordermeas.mjs'
const [program, out] = process.argv.slice(2)
const ROOT = process.env.BENCH_DIR, NODE = process.env.BENCH_NODE || 'node', TREE = process.env.TREE
const store = program.replace('messaging-', ''), REP = Number(process.env.REP || 1), GAP = Number(process.env.LAB_GAP || 1000)
mkdirSync(out, { recursive: true })
const bins = { plain: process.env.PLAIN_BIN, ordered: process.env.ORD_BIN, plain2: process.env.PLAIN_BIN, plant: process.env.PLAIN_BIN }
async function run(arm, control) {
  if (spawnSync(NODE, [`${ROOT}/harness/resetdb.mjs`, store], { stdio: 'inherit' }).status !== 0) process.exit(3)
  const win = control ? 50 : GAP >= 5000 ? 150 : 100, bpfS = GAP >= 5000 ? 40 : 30
  const env = { ...process.env, LAB_CHAT: 'est', ZAPO_BENCH_SCENARIOS: 'send_1to1,recv_1to1', ZAPO_BENCH_CONTACTS: '5', ZAPO_BENCH_STORE: store, ZAPO_BENCH_JSON: '1', LAB_IDLE_S: '0', LAB_WIN_S: String(win), LAB_AFTER_S: control ? '0' : '62', LAB_WARM: control ? '20' : '40', LAB_SETTLE_S: '15', ...(arm === 'plant' ? { LD_PRELOAD: process.env.LAB_PLANT, LAB_PLANT_US: '500' } : {}) }
  const exe = arm === 'node' ? NODE : bins[arm]
  const p = arm === 'node' ? spawn(NODE, ['--expose-gc', '--import', 'tsx', `packages/fake-server/bench-messaging-${store}/messaging.bench.ts`], { cwd: TREE, env, stdio: ['ignore', 'pipe', 'pipe'] }) : spawn(exe, [], { cwd: TREE, env, stdio: ['ignore', 'pipe', 'pipe'] })
  const r = { msgs: 0, traffic: [], drops: [], silent: null }
  let cur = null, timer, tail = '', etail = '', a, fp, counting = false, bpfFrom = 0, seen = 0
  p.stderr.on('data', (d) => {
    const lines = (etail + d).split('\n'); etail = lines.pop()
    for (const l of lines) { const k = drop(l); if (k !== null) { if (counting) r.drops.push(k) } else if (/error|timeout/i.test(l)) console.log(`${l.slice(0, 200)} [${arm}]`) }
  })
  p.stdout.on('data', (d) => {
    const lines = (tail + d).split('\n'); tail = lines.pop()
    for (const l of lines) {
      if (l === '@@T') { seen++; continue }
      const m = /^@@WIN (\w+) (begin|end)/.exec(l)
      if (!m) continue
      if (m[2] === 'begin') {
        cur = m[1]
        if (cur === 'pace') {
          seen = 0; a = sample(p.pid)
          if (control) fp = faults(p.pid, exe, out, bpfS, () => { counting = true; bpfFrom = seen }).then((c) => { counting = false; r.bpf = c; r.msgs = seen - bpfFrom })
          else timer = setInterval(() => { r.traffic.push(map(p.pid, exe)) }, 5000)
        }
        if (cur === 'after') setTimeout(() => { r.silent = map(p.pid, exe); r.peak = sample(p.pid).hwm }, 60000)
      } else if (cur === 'pace') {
        clearInterval(timer)
        const b = sample(p.pid)
        if (!control) Object.assign(r, { msgs: seen, sched: b.sched - a.sched, minflt: b.minflt - a.minflt, majflt: b.majflt - a.majflt, peak: b.hwm })
        cur = null
      }
    }
  })
  const code = await new Promise((res) => p.on('exit', (c, s) => res(c ?? s)))
  clearInterval(timer)
  if (fp) await fp
  report(`${program} ${process.env.LAB_DIR} ${GAP} rep=${REP} ${arm}`, r)
  console.log(`EXIT ${arm}${control ? ' control' : ''}: ${code} msgs=${r.msgs}`)
  if (code !== 0 || !(r.msgs > 0)) process.exitCode = 1
}
// three arms rotated and, past the third repetition, reversed; Node once, in the first repetition, for scale
const three = ['plain', 'ordered', 'plain2', 'node']
const turned = three.map((_, i) => three[(i + REP - 1) % 4])
for (const a of [...turned, ...(REP === 1 && GAP === 1000 ? ['plant'] : [])]) await run(a, false)
