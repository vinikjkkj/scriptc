// stretch-msg.mjs <program> (LAB, agentreq): one cell of a messaging bench on the counting runtime. LAB_GAP=0 is the unpatched bench's own flat-out
// scenario (FLAT_BIN), else the paced session of ladder-pace (PACE_BIN). env: LAB_DIR, LAB_GAP, LAB_SIZE (1|32), REP.
import { spawn, spawnSync } from 'node:child_process'
import { collector, mono } from './stretchlib.mjs'
const program = process.argv[2]
const ROOT = process.env.BENCH_DIR, NODE = process.env.BENCH_NODE || 'node', TREE = process.env.TREE
const store = program.replace('messaging-', ''), DIR = process.env.LAB_DIR, GAP = Number(process.env.LAB_GAP), SIZE = Number(process.env.LAB_SIZE), REP = process.env.REP
if (spawnSync(NODE, [`${ROOT}/harness/resetdb.mjs`, store], { stdio: 'inherit' }).status !== 0) process.exit(3)
const flat = GAP === 0, scenario = `${DIR}_${SIZE > 1 ? 'group' : '1to1'}`
const common = { ...process.env, SCR_LAB_STRETCH: '1', ZAPO_BENCH_STORE: store, ZAPO_BENCH_JSON: '1', ZAPO_BENCH_PREKEY_TIMEOUT_MS: '600000' }
const env = flat
  ? { ...common, ZAPO_BENCH_SCENARIOS: scenario, ...(SIZE > 1 ? { ZAPO_BENCH_GROUPS: '1', ZAPO_BENCH_GROUP_MEMBERS: String(SIZE), ZAPO_BENCH_MESSAGES: '600' } : { ZAPO_BENCH_CONTACTS: '50', ZAPO_BENCH_MESSAGES: '1500' }) }
  : { ...common, LAB_CHAT: 'est', LAB_IDLE_S: '0', LAB_AFTER_S: '3', LAB_WARM: '20', LAB_SETTLE_S: '8', LAB_WIN_S: String(GAP >= 5000 ? 120 : GAP >= 1000 ? 80 : 50),
      ...(SIZE > 1 ? { LAB_GROUP: '1', ZAPO_BENCH_SCENARIOS: 'send_group', ZAPO_BENCH_GROUPS: '1', ZAPO_BENCH_GROUP_MEMBERS: String(SIZE), ZAPO_BENCH_CONTACTS: '1' } : { ZAPO_BENCH_SCENARIOS: 'send_1to1,recv_1to1', ZAPO_BENCH_CONTACTS: '5' }) }
const p = spawn(flat ? process.env.FLAT_BIN : process.env.PACE_BIN, [], { cwd: TREE, env, stdio: ['ignore', 'pipe', 'pipe'] })
const st = collector()
let from = 0, to = 0, tail = '', etail = '', msgs = 0
p.stderr.on('data', (d) => {
  const lines = (etail + d).split('\n'); etail = lines.pop()
  for (const l of lines) if (!st.line(l) && /error|timeout/i.test(l)) console.log(l.slice(0, 200))
})
p.stdout.on('data', (d) => {
  const lines = (tail + d).split('\n'); tail = lines.pop()
  for (const l of lines) {
    if (l === '@@T') { msgs++; continue }
    if (flat ? l === `[phase-begin] ${scenario}` : l.startsWith('@@WIN pace begin')) { from = mono(); msgs = 0 }
    if (flat ? l === `[phase-end] ${scenario}` : l.startsWith('@@WIN pace end')) to = mono()
  }
})
const code = await new Promise((res) => p.on('close', (c, s) => res(c ?? s)))
st.report(`prog=${program} size=${SIZE} dir=${DIR} gap=${GAP} late=0 rep=${REP}`, from, to)
console.log(`EXIT ${code} msgs=${flat ? env.ZAPO_BENCH_MESSAGES : msgs} windowed=${from > 0 && to > from}`)
if (code !== 0 || !(from > 0 && to > from)) process.exitCode = 1
