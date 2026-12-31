// LAB (viewlayout): perf of each of the four phases of the messaging bench, ours and Node, at two sizes, so the ledger is marginal as the MARG runs are.
// burstperf.mjs <bin> <out-dir> <store> <n1,n2> <reps>
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync } from 'node:fs'
const [bin, out, store, sizes, reps] = process.argv.slice(2)
const NODE = process.env.BENCH_NODE || 'node', TREE = process.env.TREE
mkdirSync(out, { recursive: true })
const HZ = Number(spawnSync('getconf', ['CLK_TCK'], { encoding: 'utf8' }).stdout) || 100
const cpu = (pid) => { try { const s = readFileSync(`/proc/${pid}/stat`, 'utf8'); const f = s.slice(s.lastIndexOf(')') + 2).split(' '); return (Number(f[11]) + Number(f[12])) / HZ } catch { return NaN } }
let bad = 0
for (let r = 1; r <= Number(reps); r++) for (const n of sizes.split(',')) for (const a of r % 2 ? ['cand', 'node'] : ['node', 'cand']) {
  if (spawnSync(NODE, [`${process.env.BENCH_DIR}/harness/resetdb.mjs`, store], { stdio: 'inherit' }).status !== 0) process.exit(3)
  const env = { ...process.env, ZAPO_BENCH_STORE: store, ZAPO_BENCH_JSON: '1', ZAPO_BENCH_MESSAGES: n }
  const [cmd, args] = a === 'node' ? [NODE, ['--perf-basic-prof', '--interpreted-frames-native-stack', '--import', 'tsx', `packages/fake-server/bench-messaging-${store}/messaging.bench.ts`]] : [bin, []]
  const p = spawn(cmd, args, { cwd: TREE, env, stdio: ['ignore', 'pipe', 'pipe'] })
  let buf = ''
  const recs = {}, used = {}, c0 = {}
  p.stderr.on('data', () => {})
  p.stdout.on('data', (d) => {
    buf += d; const l = buf.split('\n'); buf = l.pop()
    for (const x of l) {
      const m = /^\[phase-(begin|end)\] (\w+)/.exec(x)
      if (!m) continue
      const ph = m[2]
      if (m[1] === 'begin') {
        mkdirSync(`${out}/${ph}`, { recursive: true })
        const data = `${out}/${ph}/perf-${a}-${n}-${r}.data`
        c0[ph] = cpu(p.pid)
        recs[ph] = { data, proc: spawn('perf', ['record', '-e', 'task-clock', '-c', '200000', '--call-graph', a === 'node' ? 'fp' : 'dwarf', '-o', data, '-p', String(p.pid)], { stdio: 'inherit' }) }
      } else {
        used[ph] = cpu(p.pid) - c0[ph]; recs[ph]?.proc.kill('SIGINT') // our own child
      }
    }
  })
  const code = await new Promise((end) => p.on('close', end))
  for (const { data, proc } of Object.values(recs)) {
    if (proc.exitCode === null && proc.signalCode === null) await new Promise((end) => proc.on('exit', end))
    spawnSync('bash', ['-c', `perf script --no-inline -i ${data} 2>/dev/null | gzip > ${data.replace(/data$/, 'script.gz')}; rm ${data}`], { stdio: 'inherit' })
  }
  console.log(`BURSTRUN ${a} msgs=${n} rep=${r} exit=${code} ${Object.entries(used).map(([k, v]) => `${k}=${v.toFixed(2)}`).join(' ')}`)
  if (code !== 0 || Object.keys(used).length !== 4) bad++
}
process.exit(bad ? 1 : 0)
