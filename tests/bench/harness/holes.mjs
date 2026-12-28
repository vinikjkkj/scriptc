// holes.mjs <program> <shipped-bin> <out-dir> (LAB): connected idle points around two bursts, 1 before, 4 after the second 1:1, 5 after the second group
// burst, 6 ninety seconds later with nothing sent. Run A: the binary as shipped (resident by class). Run B: the same binary under holes.so (heap walk).
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, existsSync, writeFileSync, rmSync, readdirSync } from 'node:fs'
import { basename } from 'node:path'
import { smapsAt } from './smapsat.mjs'
const [program, plain, out] = process.argv.slice(2)
const W = process.env.BENCH_WORK, ROOT = process.env.BENCH_DIR, NODE = process.env.BENCH_NODE || 'node', TREE = process.env.TREE
mkdirSync(out, { recursive: true })
const so = `${W}/holes.so`
if (spawnSync('gcc', ['-O2', '-fPIC', '-shared', '-o', so, `${ROOT}/harness/holes.c`, '-lpthread'], { stdio: 'inherit' }).status !== 0) process.exit(2)
const tab = spawnSync('nm', [plain], { maxBuffer: 1 << 28 }).stdout.toString().split('\n').map((l) => l.split(' ')).find((f) => f[2] === 'scr_cyc_trace_abs')
if (!tab) { console.log('holes: scr_cyc_trace_abs not in the symbol table'); process.exit(2) }
const store = program.replace('messaging-', '')
const POINTS = { before: [[1, 5]], one2: [[4, 5]], grp2: [[5, 5], [6, 90]] }
const until = async (f, ms) => { const t = Date.now(); while (!f() && Date.now() - t < ms) await new Promise((r) => setTimeout(r, 200)); return f() }
const dump = `${out}/walk`
async function run(label, extra) {
  if (spawnSync(NODE, [`${ROOT}/harness/resetdb.mjs`, store], { stdio: 'inherit' }).status !== 0) process.exit(3)
  const t0 = Date.now()
  const p = spawn(plain, [], { cwd: TREE, env: { ...process.env, ZAPO_BENCH_STORE: store, ZAPO_BENCH_JSON: '1', ...extra }, stdio: ['ignore', 'pipe', 'pipe'] })
  p.stderr.on('data', (d) => { for (const l of d.toString().split('\n')) if (l.startsWith('walker') || /error|timeout/i.test(l)) console.log(`${l.slice(0, 200)} [run ${label}]`) })
  const armed = new Set()
  let tail = '', chain = Promise.resolve()
  p.stdout.on('data', (d) => {
    const lines = (tail + d.toString()).split('\n'); tail = lines.pop()
    for (const l of lines) {
      const m = l.match(/^@@IDLE (\S+) begin/)
      if (!m || armed.has(m[1])) continue
      armed.add(m[1])
      console.log(`window ${m[1]} at ${Math.round((Date.now() - t0) / 1000)} s [run ${label}]`)
      for (const [n, secs] of POINTS[m[1]] ?? []) setTimeout(() => {
        chain = chain.then(async () => {
          try { console.log(`POINT ${n} +${secs}s ${smapsAt(p.pid, basename(plain))} [run ${label}]`) } catch (e) { return console.log(String(e)) }
          if (label !== 'B') return
          writeFileSync(`${dump}.go`, String(n))
          if (!(await until(() => !existsSync(`${dump}.go`), 120000))) console.log(`no walk ${n}`)
        })
      }, secs * 1000)
    }
  })
  const code = await new Promise((res) => p.on('exit', res))
  await chain
  console.log(`run ${label}: exit=${code} windows=${armed.size} secs=${Math.round((Date.now() - t0) / 1000)}`)
}
rmSync(`${dump}.go`, { force: true })
await run('A', {})
await run('B', { LD_PRELOAD: so, HS_ONLY: basename(plain), HS_OUT: dump, HH_EXE: basename(plain), HH_TRACEOFF: tab[0] })
// Node on the same patched bench: heap snapshots (after its own GC) at point 6, counted by constructor
{
  const nd = `${out}/node`
  mkdirSync(nd, { recursive: true })
  spawnSync(NODE, [`${ROOT}/harness/resetdb.mjs`, store], { stdio: 'inherit' })
  const p = spawn(NODE, ['--heapsnapshot-signal=SIGUSR2', `--diagnostic-dir=${nd}`, '--expose-gc', '--import', 'tsx', `packages/fake-server/bench-messaging-${store}/messaging.bench.ts`], { cwd: TREE, env: { ...process.env, ZAPO_BENCH_STORE: store, ZAPO_BENCH_JSON: '1' }, stdio: ['ignore', 'pipe', 'inherit'] })
  let armed = false
  p.stdout.on('data', (d) => { if (!armed && d.toString().includes('@@IDLE grp2 begin')) { armed = true; setTimeout(() => p.kill('SIGUSR2'), 90_000) } })
  console.log(`run N: exit=${await new Promise((res) => p.on('exit', res))}`)
  for (const f of readdirSync(nd).filter((f) => f.endsWith('.heapsnapshot'))) {
    const r = spawnSync('python3', [`${ROOT}/harness/nodesnap.py`, `${nd}/${f}`], { maxBuffer: 1 << 28 })
    console.log(r.stdout.toString() + r.stderr.toString().slice(-2000))
    rmSync(`${nd}/${f}`)
  }
}
spawnSync('sh', ['-c', `nm -n --defined-only '${plain}' | gzip > '${out}/nm.txt.gz'`])
for (const n of [1, 4, 5, 6]) {
  console.log(`\n=== WALK point ${n} ${program}`)
  if (!existsSync(`${dump}.${n}`)) { console.log('no dump'); continue }
  const r = spawnSync('python3', [`${ROOT}/harness/holes.py`, plain, `${dump}.${n}`], { maxBuffer: 1 << 28 })
  console.log(r.stdout.toString() + r.stderr.toString().slice(-3000))
  spawnSync('gzip', [`${dump}.${n}`])
}
