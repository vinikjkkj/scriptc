// life.mjs <program> <plain-bin> <owners-bin> <out-dir> (LAB, lab/wsagent): one long life per arm, sampled at every quiet point.
// A: the shipped binary (RSS, descriptors). N: Node (heap after gc, RSS, descriptors, active resources). C: the owners build under heapsite
// with the cycle arena off, a forced cycle collection and then a dump of the live blocks at every quiet point.
import { spawn, spawnSync } from 'node:child_process'
import { readFileSync, mkdirSync, existsSync, readdirSync, writeFileSync, openSync, readSync, closeSync } from 'node:fs'
import { basename } from 'node:path'
const [program, plain, owners, out] = process.argv.slice(2)
const W = process.env.BENCH_WORK, ROOT = process.env.BENCH_DIR, NODE = process.env.BENCH_NODE || 'node', TREE = process.env.TREE
mkdirSync(out, { recursive: true })
const so = `${W}/heapsite.so`
if (spawnSync('gcc', ['-O2', '-fPIC', '-shared', '-o', so, `${ROOT}/harness/heapsite.c`, '-lpthread'], { stdio: 'inherit' }).status !== 0) process.exit(2)
const preload = `${out}/life-node.mjs`
writeFileSync(preload, `process.on('SIGUSR2', () => { globalThis.gc(); globalThis.gc(); const m = process.memoryUsage(); process.stdout.write('LIFENODE heap=' + m.heapUsed + ' ext=' + m.external + ' ab=' + m.arrayBuffers + ' res=' + process.getActiveResourcesInfo().sort().join(',') + '\\n') })\n`)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const until = async (f, ms) => { const t = Date.now(); while (!f() && Date.now() - t < ms) await sleep(100); return f() }
const proc = (pid) => {
  try {
    const s = readFileSync(`/proc/${pid}/status`, 'utf8')
    const get = (k) => Number(new RegExp(`^${k}:\\s+(\\d+)`, 'm').exec(s)?.[1] ?? NaN)
    const fds = readdirSync(`/proc/${pid}/fd`)
    return { rss: get('VmRSS'), threads: get('Threads'), fds: fds.length }
  } catch { return { rss: NaN, threads: NaN, fds: NaN } }
}
const firstLine = (f) => { const b = Buffer.alloc(200), fd = openSync(f, 'r'); const n = readSync(fd, b, 0, 200, 0); closeSync(fd); return b.toString('utf8', 0, n).split('\n')[0] }
const series = {}
const counts = {}
const note = (arm, cycle, values) => {
  console.log(`LIFE arm=${arm} cycle=${cycle} ${Object.entries(values).map(([k, v]) => `${k}=${v}`).join(' ')}`)
  for (const [k, v] of Object.entries(values)) if (typeof v === 'number') ((series[`${arm}.${k}`] ??= [])[cycle] = v)
}
const store = program.replace('messaging-', '')
const dump = `${out}/life-owners.txt`
async function run(arm, cmd, env) {
  if (store !== 'memory' && spawnSync(NODE, [`${ROOT}/harness/resetdb.mjs`, store], { stdio: 'inherit' }).status !== 0) process.exit(3)
  const started = Date.now()
  const p = spawn(cmd[0], cmd.slice(1), { cwd: TREE, env: { ...process.env, ZAPO_BENCH_STORE: store, ZAPO_BENCH_JSON: '1', ...env }, stdio: ['ignore', 'pipe', 'pipe'] })
  let tail = '', err = '', shots = 0, collected = '', nodeLine = '', busy = Promise.resolve(), errs = 0
  p.stderr.on('data', (d) => {
    for (const l of d.toString().split('\n')) {
      if (l.startsWith('LABCOLLECT done')) collected = l
      else if (l) err = (err + l + '\n').slice(-4000)
    }
  })
  p.stdout.on('data', (d) => {
    const lines = (tail + d.toString()).split('\n'); tail = lines.pop()
    for (const l of lines) {
      if (l.startsWith('LIFENODE ')) nodeLine = l
      else if (l.startsWith('@@LIFEERR') && ++errs <= 20) console.log(`${l} [arm ${arm}]`)
      else if (l.startsWith('@@LIFE end')) console.log(`${l} [arm ${arm}]`)
      const m = /^@@LIFE (\d+) quiet (.*)/.exec(l)
      if (!m) continue
      const cycle = Number(m[1])
      ;(counts[arm] ??= [])[cycle] = m[2]
      busy = busy.then(async () => {
        await sleep(2500)
        const s = proc(p.pid)
        if (arm === 'N') {
          nodeLine = ''
          p.kill('SIGUSR2')
          await until(() => nodeLine !== '', 3000)
          const g = (k) => Number(new RegExp(`${k}=(\\d+)`).exec(nodeLine)?.[1] ?? NaN)
          note(arm, cycle, { ...s, live: g('heap') + g('ext'), heap: g('heap'), ext: g('ext'), res: (/res=(\S*)/.exec(nodeLine)?.[1] ?? '').split(',').length })
        } else if (arm === 'C') {
          collected = ''
          p.kill('SIGURG')
          await until(() => collected !== '', 3000)
          const n = shots + 1
          p.kill('SIGUSR2')
          const ok = await until(() => existsSync(`${dump}.${n}`), 3500)
          if (ok) shots = n
          const g = (k) => Number(new RegExp(` ${k}=(\\d+)`).exec(collected)?.[1] ?? NaN)
          note(arm, cycle, { ...s, live: ok ? Number(firstLine(`${dump}.${n}`).split(' ')[1]) : NaN, cycobjs: g('live'), timers: g('timers'), dump: ok ? n : 'none' })
        } else note(arm, cycle, s)
      })
    }
  })
  const code = await new Promise((res) => p.on('exit', res))
  await busy
  console.log(`LIFERUN arm=${arm} exit=${code} secs=${Math.round((Date.now() - started) / 1000)} errors=${errs}`)
  if (code !== 0) console.log(err.split('\n').slice(-30).join('\n'))
}
const nodeCmd = [NODE, '--expose-gc', '--import', preload, '--import', 'tsx', `packages/fake-server/bench-messaging-${store}/messaging.bench.ts`]
await run('N', nodeCmd, {})
await run('A', [plain], {})
await run('C', ['env', `LD_PRELOAD=${so}`, `HS_ONLY=${basename(owners)}`, `HS_OUT=${dump}`, 'HS_SIG=1', 'SCR_CYCLE_ARENA=0', 'SCR_LAB_COLLECT=1', owners], {})

// every arm must have delivered the same events at every quiet point, or a low number is lost messages
for (const arm of ['A', 'C']) {
  const bad = (counts.N ?? []).findIndex((v, c) => v !== counts[arm]?.[c])
  console.log(`LIFECOUNT arm=${arm} vs=N cycles=${(counts[arm] ?? []).length}/${(counts.N ?? []).length} ${bad < 0 && (counts[arm] ?? []).length === (counts.N ?? []).length ? 'equal' : `DIFFER at cycle ${bad}: N[${counts.N?.[bad]}] ${arm}[${counts[arm]?.[bad]}]`} last=[${counts[arm]?.at(-1)}]`)
}

// the slope of the second half, per cycle, by least squares, with its standard error
for (const [key, v] of Object.entries(series)) {
  const last = v.length - 1
  const pts = []
  for (let c = Math.floor(last / 2); c <= last; c += 1) if (Number.isFinite(v[c])) pts.push([c, v[c]])
  if (pts.length < 4) continue
  const n = pts.length, mx = pts.reduce((a, p) => a + p[0], 0) / n, my = pts.reduce((a, p) => a + p[1], 0) / n
  const sxx = pts.reduce((a, p) => a + (p[0] - mx) ** 2, 0)
  const slope = pts.reduce((a, p) => a + (p[0] - mx) * (p[1] - my), 0) / sxx
  const se = Math.sqrt(pts.reduce((a, p) => a + (p[1] - my - slope * (p[0] - mx)) ** 2, 0) / Math.max(n - 2, 1) / sxx)
  console.log(`SLOPE ${program} ${key} per_cycle=${slope.toFixed(1)} se=${se.toFixed(1)} n=${n} first=${v[pts[0][0]]} last=${v[pts[n - 1][0]]}`)
}

// what grew in our live heap between the middle and the end, by owner and allocator
const report = (n) => {
  const r = spawnSync('python3', [`${ROOT}/harness/heapsite.py`, owners, `${dump}.${n}`], { maxBuffer: 1 << 28, env: { ...process.env, HS_FRAMES: '4' } })
  return new Map(r.stdout.toString().split('\n').filter((l) => l.startsWith('ROW|')).map((l) => { const f = l.split('|'); return [`${f[3]}|${f[4]}`, [Number(f[1]), Number(f[2])]] }))
}
let shots = 0
while (existsSync(`${dump}.${shots + 1}`)) shots += 1
if (shots >= 6) {
  for (const [u, v] of [[Math.ceil(shots / 2), shots], [shots - 5, shots]]) {
    const a = report(u), b = report(v)
    const d = [...new Set([...a.keys(), ...b.keys()])].map((k) => { const x = a.get(k) ?? [0, 0], y = b.get(k) ?? [0, 0]; return [y[0] - x[0], y[1] - x[1], k] }).filter((x) => x[0] !== 0).sort((x, y) => Math.abs(y[0]) - Math.abs(x[0]))
    console.log(`\n=== GROWN dump ${u} to ${v}: total ${d.reduce((t, x) => t + x[0], 0)} B, ${d.reduce((t, x) => t + x[1], 0)} blocks (rows of 16 KiB and more)`)
    for (const x of d.slice(0, 45)) console.log(`GREW|${u}>${v}|${x[0]}|${x[1]}|${x[2].slice(0, 400)}`)
  }
}
