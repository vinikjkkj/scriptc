// live.mjs <owners-bin> <out-dir> (LAB): live bytes per session and per message in flight, compiled and Node, messaging-memory.
// Four configurations of (contacts, sends in flight), REPS each. Per phase: the largest live sample; per idle window: the last one.
import { spawn, spawnSync } from 'node:child_process'
import { readFileSync, existsSync, mkdirSync } from 'node:fs'
const [bin, out] = process.argv.slice(2)
const W = process.env.BENCH_WORK, ROOT = process.env.BENCH_DIR, NODE = process.env.BENCH_NODE || 'node', TREE = process.env.TREE
mkdirSync(out, { recursive: true })
const so = `${W}/livesample.so`
if (spawnSync('gcc', ['-O2', '-fPIC', '-shared', '-o', so, `${ROOT}/harness/livesample.c`, '-lpthread'], { stdio: 'inherit' }).status !== 0) process.exit(2)
const entry = `${TREE}/packages/fake-server/bench-messaging-memory/messaging.bench.ts`
const reps = Number(process.env.LIVE_REPS || 2)
let seq = 0
for (const [contacts, inflight] of [[1000, 0], [200, 0], [1000, 100], [200, 100]]) {
  for (const lane of ['ours', 'node']) {
    for (let rep = 1; rep <= reps; rep++) {
      const f = `${out}/live${seq++}.txt`
      const env = { ...process.env, ZAPO_BENCH_STORE: 'memory', ZAPO_BENCH_JSON: '1', ZAPO_BENCH_CONTACTS: String(contacts), ZAPO_BENCH_INFLIGHT: String(inflight), LIVE_OUT: f }
      const cmd = lane === 'ours'
        ? ['env', `LD_PRELOAD=${so}`, 'SCR_CYCLE_ARENA=0', bin]
        : [NODE, '--expose-gc', '--import', `${ROOT}/harness/nodelive.mjs`, '--import', 'tsx', entry]
      const marks = []
      const p = spawn(cmd[0], cmd.slice(1), { cwd: TREE, env, stdio: ['ignore', 'pipe', 'inherit'] })
      let buf = ''
      p.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); const m = /^(?:\[phase-(begin|end)\] (\S+)|@@IDLE (\S+) (begin|end))/.exec(l); if (m) marks.push([Date.now(), m[1] ? `${m[2]}:${m[1]}` : `idle-${m[3]}:${m[4]}`]) } })
      const kill = setTimeout(() => p.kill('SIGKILL'), 900e3)
      const code = await new Promise((r) => p.on('exit', r))
      clearTimeout(kill)
      const s = existsSync(f) ? readFileSync(f, 'utf8').trim().split('\n').map((l) => l.split(' ').map(Number)) : []
      const span = (a) => { const b = marks.find((m) => m[1] === `${a}:begin`), e = marks.find((m) => m[1] === `${a}:end`); return b && e ? s.filter((x) => x[0] >= b[0] && x[0] <= e[0]).map((x) => x[1]) : [] }
      const cols = []
      for (const ph of ['send_1to1', 'recv_1to1', 'send_group', 'recv_group']) { const v = span(ph); cols.push(`${ph}_max=${v.length ? Math.max(...v) : -1} n=${v.length}`) }
      for (const w of ['idle-before', 'idle-after']) { const v = span(w); cols.push(`${w.replace('-', '_')}=${v.length ? v[v.length - 1] : -1}`) }
      cols.push(`all_max=${s.reduce((a, x) => Math.max(a, x[1]), -1)}`)
      console.log(`LIVE lane=${lane} contacts=${contacts} inflight=${inflight} rep=${rep} exit=${code} samples=${s.length} ${cols.join(' ')}`)
    }
  }
}
