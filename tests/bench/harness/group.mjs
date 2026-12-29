// group.mjs <program> <out-dir> (LAB, ram10): one paced GROUP cell of a messaging bench, arms plain | node | plain2 on one machine, then a plain control run
// (code drops and faults per message). One group of 256 members with two devices each. env: PLAIN_BIN, LAB_DIR, LAB_GAP, REP.
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { sample, map, faults, drop, report } from './ordermeas.mjs'
const [program, out] = process.argv.slice(2)
const ROOT = process.env.BENCH_DIR, NODE = process.env.BENCH_NODE || 'node', TREE = process.env.TREE
const store = program.replace('messaging-', ''), REP = Number(process.env.REP || 1), GAP = Number(process.env.LAB_GAP || 1000)
mkdirSync(out, { recursive: true })
async function run(arm, control) {
  if (spawnSync(NODE, [`${ROOT}/harness/resetdb.mjs`, store], { stdio: 'inherit' }).status !== 0) process.exit(3)
  const win = control ? 50 : GAP >= 5000 ? 150 : 100, bpfS = GAP >= 5000 ? 40 : 30
  const env = { ...process.env, LAB_GROUP: '1', LAB_CHAT: 'est', ZAPO_BENCH_SCENARIOS: 'send_group', ZAPO_BENCH_GROUPS: '1', ZAPO_BENCH_GROUP_MEMBERS: '256', ZAPO_BENCH_CONTACTS: '1', ZAPO_BENCH_STORE: store, ZAPO_BENCH_JSON: '1', ZAPO_BENCH_PREKEY_TIMEOUT_MS: '600000', LAB_IDLE_S: '0', LAB_WIN_S: String(win), LAB_AFTER_S: control ? '0' : '65', LAB_WARM: '20', LAB_SETTLE_S: '15', ...(control ? { SCR_TEXT_DROP_STAT: '1' } : {}) }
  const exe = arm === 'node' ? NODE : process.env.PLAIN_BIN
  const p = arm === 'node' ? spawn(NODE, ['--expose-gc', '--import', 'tsx', `packages/fake-server/bench-messaging-${store}/messaging.bench.ts`], { cwd: TREE, env, stdio: ['ignore', 'pipe', 'pipe'] }) : spawn(exe, [], { cwd: TREE, env, stdio: ['ignore', 'pipe', 'pipe'] })
  const r = { msgs: 0, traffic: [], drops: [], silent: null }
  const tag = `${program} ${process.env.LAB_DIR} ${GAP} rep=${REP} ${arm}`
  let cur = null, timer, tail = '', etail = '', a, fp, counting = false, bpfFrom = 0, seen = 0, lat = '', enc = []
  p.stderr.on('data', (d) => {
    const lines = (etail + d).split('\n'); etail = lines.pop()
    for (const l of lines) { const k = drop(l); if (k !== null) { if (counting) r.drops.push(k) } else if (/error|timeout/i.test(l)) console.log(`${l.slice(0, 200)} [${arm}]`) }
  })
  p.stdout.on('data', (d) => {
    const lines = (tail + d).split('\n'); tail = lines.pop()
    for (const l of lines) {
      if (l === '@@T') { seen++; continue }
      if (l.startsWith('LAT ')) { lat = l.slice(4); continue }
      if (l.startsWith('@@ENC ')) { enc.push(l.slice(6)); continue }
      const m = /^@@WIN (\w+) (begin|end)/.exec(l)
      if (!m) continue
      if (m[2] === 'begin') {
        cur = m[1]
        if (cur === 'pace') {
          seen = 0
          if (control) fp = faults(p.pid, exe, out, bpfS, () => { counting = true; bpfFrom = seen }).then((c) => { counting = false; r.bpf = c; r.msgs = seen - bpfFrom })
          else { a = sample(p.pid); timer = setInterval(() => { r.traffic.push(map(p.pid, exe)) }, 5000) }
        }
        if (cur === 'after') setTimeout(() => { r.silent = map(p.pid, exe); r.peak = sample(p.pid).hwm }, 60000)
      } else if (cur === 'pace') {
        clearInterval(timer)
        if (!control) { const b = sample(p.pid); Object.assign(r, { msgs: seen, sched: b.sched - a.sched, minflt: b.minflt - a.minflt, majflt: b.majflt - a.majflt, peak: b.hwm }) }
        cur = null
      }
    }
  })
  const code = await new Promise((res) => p.on('exit', (c, s) => res(c ?? s)))
  clearInterval(timer)
  if (fp) await fp
  report(tag, r)
  console.log(`LAT ${tag}: ${lat}`)
  console.log(`ENC ${tag}: ${enc.join(' | ')}`)
  console.log(`EXIT ${arm}${control ? ' control' : ''}: ${code} msgs=${r.msgs}`)
  if (code !== 0 || !(r.msgs > 0)) process.exitCode = 1
}
for (const a of [['plain', 'node', 'plain2'], ['node', 'plain2', 'plain'], ['plain2', 'plain', 'node']][(REP - 1) % 3]) await run(a, false)
await run('plain', true)
