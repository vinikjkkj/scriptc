// idleheap.mjs <program> <plain-bin> <owners-bin> <out-dir> (LAB): the two idle states, connected before traffic (1) and after all of it (2).
// Run A: the shipped binary as it is, resident pages by class. Run B: the shipped binary under heapsite (what malloc_trim(0) returns there, free runs).
// Run C: the owners build, cycle arena off, under heapsite: the live blocks by owner.
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, existsSync, readdirSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename } from 'node:path'
import { smapsAt } from './smapsat.mjs'
const [program, plain, owners, out] = process.argv.slice(2)
const W = process.env.BENCH_WORK, ROOT = process.env.BENCH_DIR, NODE = process.env.BENCH_NODE || 'node', TREE = process.env.TREE
mkdirSync(out, { recursive: true })
const so = `${W}/heapsite.so`
if (spawnSync('gcc', ['-O2', '-fPIC', '-shared', '-o', so, `${ROOT}/harness/heapsite.c`, '-lpthread'], { stdio: 'inherit' }).status !== 0) process.exit(2)
let seq = 0
const POINTS = [[1, 'before'], [2, 'one1'], [3, 'grp1'], [4, 'one2'], [5, 'grp2']]
const until = async (f, ms) => { const t = Date.now(); while (!f() && Date.now() - t < ms) await new Promise((r) => setTimeout(r, 200)); return f() }
async function run(label, prefix, bin, dump) {
  if (program === 'rest') {
    const req = createRequire(process.env.ZB_APP + '/package.json')
    const mysql = req('mysql2/promise')
    const db = `zapo_idle${seq++}`
    const c = await mysql.createConnection({ host: process.env.ZAPO_TEST_MYSQL_HOST ?? '127.0.0.1', port: Number(process.env.ZAPO_TEST_MYSQL_PORT ?? 3306), user: 'root', password: process.env.ZAPO_TEST_MYSQL_PASSWORD ?? '' })
    await c.query(`DROP DATABASE IF EXISTS ${db}`); await c.query(`CREATE DATABASE ${db}`); await c.end()
    const env = { ...process.env, RR_OUT: `${out}/${db}`, RR_APPDIR: `${W}/rest`, RR_DBPORT: process.env.ZAPO_TEST_MYSQL_PORT ?? '3306', ZAPO_FAKE_SERVER: `${TREE}/packages/fake-server`, RR_HS_SIG: '1', RR_SMAPS_EXE: basename(bin) }
    const r = spawnSync(NODE, ['--import', 'tsx', `${ROOT}/rest/arm.mts`, 'arm', db, ...prefix], { cwd: TREE, env, maxBuffer: 1 << 28, timeout: 900e3 })
    console.log(`run ${label}: exit=${r.status}`)
    for (const l of r.stdout.toString().split('\n')) if (l.startsWith('IDLEAT')) console.log(`${l} [run ${label}]`)
  } else {
    const store = program.replace('messaging-', '')
    if (spawnSync(NODE, [`${ROOT}/harness/resetdb.mjs`, store], { stdio: 'inherit' }).status !== 0) process.exit(3)
    const p = spawn(prefix[0], prefix.slice(1), { cwd: TREE, env: { ...process.env, ZAPO_BENCH_STORE: store, ZAPO_BENCH_JSON: '1' }, stdio: ['ignore', 'pipe', 'pipe'] })
    p.stderr.on('data', (d) => { for (const l of d.toString().split('\n')) if (l.startsWith('LABCOLLECT')) console.log(l) })
    const armed = new Set()
    let tail = ''
    p.stdout.on('data', (d) => {
      const lines = (tail + d.toString()).split('\n'); tail = lines.pop()
      for (const l of lines) if (l.startsWith('ENT|')) console.log(l)
      for (const [n, tag] of POINTS) if (!armed.has(n) && d.toString().includes(`@@IDLE ${tag} begin`)) {
        armed.add(n)
        setTimeout(async () => {
          if (label === 'E') return
          try { console.log(`IDLEAT ${n} ${smapsAt(p.pid, basename(bin))} [run ${label}]`) } catch (e) { console.log(String(e)) }
          if (label === 'A') return
          p.kill('SIGUSR2')
          // each idle point twice: as it stands (odd) and after a forced cycle collection (even); run C only
          if (label === 'C') {
            const first = 2 * n - 1
            if (!(await until(() => existsSync(`${dump}.${first}`), 60000))) return console.log(`no dump ${first}`)
            await new Promise((r) => setTimeout(r, 1000)); p.kill('SIGURG')
            await new Promise((r) => setTimeout(r, 2000)); p.kill('SIGUSR2')
            console.log(`dump ${first + 1}: ${await until(() => existsSync(`${dump}.${first + 1}`), 60000)}`)
          }
        }, 5000)
      }
    })
    const code = await new Promise((res) => p.on('exit', res))
    console.log(`run ${label}: exit=${code} idle points=${armed.size}`)
  }
}
const env = (bin, dump, extra) => ['env', `LD_PRELOAD=${so}`, `HS_ONLY=${basename(bin)}`, `HS_OUT=${dump}`, 'HS_SIG=1', ...extra, bin]
const store = program.replace('messaging-', '')
mkdirSync(`${out}/node`, { recursive: true })
if (!process.env.NODEONLY) await run('A', [plain], plain)
const dump = `${out}/idle-owners.txt`
if (!process.env.NODEONLY) await run('C', env(owners, dump, ['SCR_CYCLE_ARENA=0', 'HS_HOLD=1', 'SCR_LAB_COLLECT=1']), owners, dump)
// Node once more with every Map and Set counted (no snapshot: the counting classes would be in it)
await run('E', [NODE, '--expose-gc', '--import', `${ROOT}/harness/entries.mjs`, '--import', 'tsx', `packages/fake-server/bench-messaging-${store}/messaging.bench.ts`], 'node')
// Node, the same bench entry: a heap snapshot at each idle point (Node collects first)
await run('N', [NODE, '--heapsnapshot-signal=SIGUSR2', `--diagnostic-dir=${out}/node`, '--expose-gc', '--import', 'tsx', `packages/fake-server/bench-messaging-${store}/messaging.bench.ts`], 'node')
const rows = {}
for (const n of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) {
  console.log(`\n=== IDLE HEAP ${program} idle-owners state ${n} (${POINTS[Math.ceil(n / 2) - 1][1]}${n % 2 ? '' : ', after a forced collect'})`)
  if (!existsSync(`${dump}.${n}`)) { console.log('no dump'); continue }
  const r = spawnSync('python3', [`${ROOT}/harness/heapsite.py`, owners, `${dump}.${n}`], { maxBuffer: 1 << 28, env: { ...process.env, HS_FRAMES: '6',  } })
  const text = r.stdout.toString()
  console.log(text + r.stderr.toString().slice(-3000))
  rows[n] = new Map(text.split('\n').filter((l) => l.startsWith('ROW|')).map((l) => { const f = l.split('|'); return [`${f[3]}|${f[4]}`, [Number(f[1]), Number(f[2])]] }))
}
for (const [u, v] of [[2, 4], [4, 6], [6, 8], [8, 10]]) if (rows[u] && rows[v]) {
  const d = [...new Set([...rows[u].keys(), ...rows[v].keys()])].map((k) => { const a = rows[u].get(k) ?? [0, 0], b = rows[v].get(k) ?? [0, 0]; return [b[0] - a[0], b[1] - a[1], k] }).filter((x) => x[0] !== 0).sort((x, y) => Math.abs(y[0]) - Math.abs(x[0]))
  console.log(`\n=== GROWN from state ${u} to ${v}: total ${d.reduce((t, x) => t + x[0], 0)} B, ${d.reduce((t, x) => t + x[1], 0)} blocks`)
  for (const x of d.slice(0, 60)) console.log(`GREW|${u}>${v}|${x[0]}|${x[1]}|${x[2]}`)
}
for (const [u, v] of [[1, 2], [3, 4]]) if (rows[u] && rows[v]) {
  console.log(`\n=== COLLECTED by the forced collect (state ${u} minus state ${v}; rows of 16 KiB and more in either)`)
  const d = [...new Set([...rows[u].keys(), ...rows[v].keys()])].map((k) => { const a = rows[u].get(k) ?? [0, 0], b = rows[v].get(k) ?? [0, 0]; return [a[0] - b[0], a[1] - b[1], k] }).filter((x) => x[0] !== 0).sort((x, y) => y[0] - x[0])
  console.log(`GONE total ${d.reduce((t, x) => t + x[0], 0)} B, ${d.reduce((t, x) => t + x[1], 0)} blocks`)
  for (const x of d.slice(0, 40)) console.log(`GONE|${x[0]}|${x[1]}|${x[2]}`)
}
const snaps = existsSync(`${out}/node`) ? readdirSync(`${out}/node`).filter((f) => f.endsWith('.heapsnapshot')).sort() : []
snaps.forEach((f, i) => {
  console.log(`\n=== NODE SNAPSHOT state ${i + 1}`)
  const r = spawnSync('python3', [`${ROOT}/harness/nodesnap.py`, `${out}/node/${f}`], { maxBuffer: 1 << 28 })
  console.log(r.stdout.toString() + r.stderr.toString().slice(-3000))
  rmSync(`${out}/node/${f}`)
})
