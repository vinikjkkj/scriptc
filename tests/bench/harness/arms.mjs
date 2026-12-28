// lab/dynmysql: arms.mjs REPS STORE ARMDIR target-parser... (with binaries ARMDIR/<arm>.bin and parsers ARMDIR/<arm>.js). One phase, send_group, per
// arm and lane: task-clock of the phase by perf stat (REPS interleaved runs, Node with the same edited parser) and the phase's instructions by
// callgrind with instrumentation switched on between the phase marks (compiled lane, fewer messages).
import { spawn, spawnSync } from 'node:child_process'
import { copyFileSync, readFileSync, existsSync } from 'node:fs'
const ROOT = process.env.BENCH_DIR, NODE = process.env.BENCH_NODE || 'node', TREE = process.env.TREE, W = process.env.BENCH_WORK, ART = process.env.ART
const [reps, store, dir, ...targets] = process.argv.slice(2)
const ARMS = ['base', 'a', 'b', 'c', 'd', 'g', 'm', 'n', 'e', 'f'].filter((a) => existsSync(`${dir}/${a}.bin`))
const PHASE = 'send_group', MSGS = 1000, IR_MSGS = 100, ROWS = 503
const use = (arm) => { for (const t of targets) copyFileSync(`${dir}/${arm}.js`, t) }
const reset = () => { if (spawnSync(NODE, [`${ROOT}/harness/resetdb.mjs`, store], { stdio: 'inherit' }).status !== 0) process.exit(3) }
async function run(cmd, msgs, begin, end) {
  reset()
  let t0 = 0, wall = 0
  const code = await new Promise((done) => {
    const p = spawn(cmd[0], cmd.slice(1), { cwd: TREE, env: { ...process.env, ZAPO_BENCH_STORE: store, ZAPO_BENCH_JSON: '1', ZAPO_BENCH_SCENARIOS: PHASE, ZAPO_BENCH_MESSAGES: String(msgs), ZAPO_BENCH_PREKEY_TIMEOUT_MS: '600000' }, stdio: ['ignore', 'pipe', 'pipe'] })
    let buf = '', err = ''
    p.stderr.on('data', (d) => { err = (err + d).slice(-3000) })
    p.stdout.on('data', (d) => {
      buf += d
      const l = buf.split('\n'); buf = l.pop()
      for (const x of l) {
        if (x === `[phase-begin] ${PHASE}`) { t0 = Date.now(); begin(p.pid) }
        else if (x === `[phase-end] ${PHASE}`) { wall = Date.now() - t0; end(p.pid) }
      }
    })
    p.on('close', (c) => { if (c !== 0) console.log(`ARMERR exit=${c} ${cmd[0]} ${err}`); done(c) })
  })
  return { code, wall }
}
const ms = {}
for (let rep = 0; rep < Number(reps); rep++) {
  for (const arm of ARMS) {
    use(arm)
    for (const lane of ['node', 'cand']) {
      const out = `${W}/stat-${arm}-${lane}-${rep}.txt`
      let perf = null, closed = null
      const cmd = lane === 'node' ? [NODE, '--import', 'tsx', `packages/fake-server/bench-messaging-${store}/messaging.bench.ts`] : [`${dir}/${arm}.bin`]
      const { code, wall } = await run(cmd, MSGS, (pid) => { perf = spawn('perf', ['stat', '-e', 'task-clock', '-x', ',', '-p', String(pid), '-o', out], { stdio: 'inherit' }); closed = new Promise((r) => perf.on('close', r)) }, () => perf?.kill('SIGINT'))
      await closed
      const m = existsSync(out) ? /^([\d.]+),msec,task-clock/m.exec(readFileSync(out, 'utf8')) : null
      const cpu = m ? Number(m[1]) : NaN
      ;(ms[`${arm} ${lane}`] ??= []).push({ cpu, wall })
      console.log(`ARMRUN ${arm} ${lane} rep=${rep} exit=${code} phase_cpu_ms=${cpu} wall_ms=${wall}`)
    }
  }
}
const med = (v) => [...v].sort((a, b) => a - b)[v.length >> 1]
const ir = {}
for (const arm of ARMS) {
  use(arm)
  const out = `${ART}/arm-${arm}.callgrind`
  const ctl = (on) => (pid) => { const r = spawnSync('callgrind_control', ['-i', on, String(pid)], { encoding: 'utf8' }); if (r.status !== 0) console.log(`ARMCTL ${arm} ${on} status=${r.status} ${String(r.stderr).slice(0, 200)}`) }
  const { code } = await run(['valgrind', '--tool=callgrind', '--instr-atstart=no', `--callgrind-out-file=${out}`, `${dir}/${arm}.bin`], IR_MSGS, ctl('on'), ctl('off'))
  const m = existsSync(out) ? /^(?:summary|totals):\s+(\d+)/m.exec(readFileSync(out, 'utf8')) : null
  ir[arm] = m ? Number(m[1]) : NaN
  console.log(`ARMIR ${arm} exit=${code} phase_ir=${ir[arm]} per_row=${Math.round(ir[arm] / IR_MSGS / ROWS)}`)
}
use('base')
for (const arm of ARMS) {
  for (const lane of ['node', 'cand']) {
    const v = ms[`${arm} ${lane}`], b = ms[`base ${lane}`]
    const cpu = med(v.map((x) => x.cpu)), wall = med(v.map((x) => x.wall))
    console.log(`ARMSUM ${arm} ${lane} cpu_us_per_row=${(cpu * 1000 / MSGS / ROWS).toFixed(2)} wall_us_per_row=${(wall * 1000 / MSGS / ROWS).toFixed(2)} cpu_saved=${(100 * (1 - cpu / med(b.map((x) => x.cpu)))).toFixed(1)}%${lane === 'cand' ? ` ir_saved=${(100 * (1 - ir[arm] / ir.base)).toFixed(1)}%` : ''}`)
  }
}
