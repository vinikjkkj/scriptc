// pmustat.mjs SIZES REPS STORE node|label:binary...: hardware counters of the CLIENT process while one phase runs, on a runner that exposes the PMU.
// perf stat attaches to the client (all its threads) when the phase begins and stops when it ends, so the fake server process is not counted and no
// arm runs under a profiler. Two session sizes per arm on one machine: the marginal is the difference. Arm order swaps on odd reps.
import { spawn, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
const NODE = process.env.BENCH_NODE || 'node', TREE = process.env.TREE, PHASE = process.env.PMU_PHASE || 'send_group', JOB = process.env.PMU_JOB || '1'
const [sizesArg, repsArg, store, ...arms] = process.argv.slice(2)
const EVENTS = 'task-clock,cycles,instructions,cycles:u,instructions:u,branch-misses,L1-icache-load-misses,L1-dcache-load-misses,LLC-load-misses,iTLB-load-misses,dTLB-load-misses,context-switches,page-faults'
function lane(cmd, n, out) {
  // every run starts from an empty database
  if (store !== 'memory' && spawnSync(NODE, [`${process.env.BENCH_DIR}/harness/resetdb.mjs`, store], { stdio: 'inherit' }).status !== 0) process.exit(3)
  return new Promise((end) => {
    const p = spawn(cmd[0], cmd.slice(1), { cwd: TREE, env: { ...process.env, ZAPO_BENCH_STORE: store, ZAPO_BENCH_JSON: '1', ZAPO_BENCH_MESSAGES: String(n), ZAPO_BENCH_SCENARIOS: PHASE }, stdio: ['ignore', 'pipe', 'ignore'] })
    let perf = null, done = null, buf = ''
    p.stdout.on('data', (d) => {
      buf += d
      const l = buf.split('\n'); buf = l.pop()
      for (const x of l) {
        const m = /^\[phase-(begin|end)\] (\w+)/.exec(x)
        if (!m || m[2] !== PHASE) continue
        if (m[1] === 'begin') {
          perf = spawn('sudo', ['perf', 'stat', '-x', ';', '-o', out, '-e', EVENTS, '-p', String(p.pid)], { stdio: 'ignore' })
          done = new Promise((ok) => perf.on('close', ok))
        } else if (perf) spawnSync('sudo', ['pkill', '-INT', '-f', `perf stat -x ; -o ${out} `])
      }
    })
    p.on('close', async (code) => { if (done) await done; end(code) })
  })
}
for (let r = 0; r < Number(repsArg); r += 1) for (const n of sizesArg.split(',').map(Number)) for (const a of r % 2 ? [...arms].reverse() : arms) {
  const isNode = a === 'node'
  const label = isNode ? 'node' : a.slice(0, a.indexOf(':'))
  const cmd = isNode ? [NODE, '--import', 'tsx', `packages/fake-server/bench-messaging-${store}/messaging.bench.ts`] : [a.slice(a.indexOf(':') + 1)]
  const out = `${process.env.BENCH_WORK}/stat-${store}-${label}-${n}-${r}.txt`
  const code = await lane(cmd, n, out)
  let text = ''
  try { text = readFileSync(out, 'utf8') } catch {}
  for (const line of text.split('\n')) {
    const f = line.split(';')
    if (f.length < 3 || line.startsWith('#')) continue
    console.log(`PMUSTAT job=${JOB} arm=${label} msgs=${n} rep=${r} exit=${code} event=${store}/${f[2]} value=${f[0].replace(/ /g, '_')} running=${f[4] ?? ''}`)
  }
}
