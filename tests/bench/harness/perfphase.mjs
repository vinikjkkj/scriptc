// lab/dynmysql: perfphase.mjs PHASE label:binary... One run per binary with perf recording only between [phase-begin] PHASE and
// [phase-end] PHASE. Prints the share per shared object, the self top and the inclusive top (call graph unwound from dwarf).
import { spawn, spawnSync } from 'node:child_process'
const ROOT = process.env.BENCH_DIR, NODE = process.env.BENCH_NODE || 'node', TREE = process.env.TREE, W = process.env.BENCH_WORK
const [phase, ...arms] = process.argv.slice(2)
for (const a of arms) {
  const label = a.slice(0, a.indexOf(':')), bin = a.slice(a.indexOf(':') + 1), data = `${W}/perf-${label}.data`
  if (spawnSync(NODE, [`${ROOT}/harness/resetdb.mjs`, 'mysql'], { stdio: 'inherit' }).status !== 0) process.exit(3)
  let perf = null, done = null, began = 0, ms = 0
  const code = await new Promise((end) => {
    const p = spawn(bin, [], { cwd: TREE, env: { ...process.env, ZAPO_BENCH_STORE: 'mysql', ZAPO_BENCH_JSON: '1' }, stdio: ['ignore', 'pipe', 'inherit'] })
    let buf = ''
    p.stdout.on('data', (d) => {
      buf += d
      const l = buf.split('\n'); buf = l.pop()
      for (const x of l) {
        if (x === `[phase-begin] ${phase}`) {
          began = Date.now()
          perf = spawn('perf', ['record', '-F', '499', '--call-graph=dwarf,16384', '-p', String(p.pid), '-o', data], { stdio: ['ignore', 'inherit', 'inherit'] })
          done = new Promise((r) => perf.on('close', r))
        } else if (x === `[phase-end] ${phase}` && perf) { ms = Date.now() - began; perf.kill('SIGINT') }
      }
    })
    p.on('close', end)
  })
  if (!perf) { console.log(`PHASE arm=${label} exit=${code}: phase ${phase} never began`); process.exit(4) }
  await done
  console.log(`PHASE arm=${label} phase=${phase} exit=${code} wall_ms=${ms} (with perf attached)`)
  const report = (args, n) => spawnSync('perf', ['report', '-i', data, '--stdio', '-g', 'none', '--percent-limit', '0.5', ...args], { encoding: 'utf8', maxBuffer: 1 << 28 }).stdout.split('\n').filter((x) => x.trim()).slice(0, n)
  for (const [title, args, n] of [['per object', ['--no-children', '--sort', 'dso'], 14], ['self', ['--no-children', '--sort', 'sym'], 60], ['inclusive', ['--children', '--sort', 'sym'], 110]]) {
    console.log(`PHASE arm=${label} --- ${title}`)
    for (const x of report(args, n)) console.log('PHASE ' + x.slice(0, 200))
  }
}
