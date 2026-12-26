// idleheap.mjs <program> <plain-bin> <owners-bin> <out-dir> (LAB): the two idle states, connected before traffic (1) and after all of it (2).
// Run A: the shipped binary as it is, resident pages by class. Run B: the shipped binary under heapsite (what malloc_trim(0) returns there, free runs).
// Run C: the owners build, cycle arena off, under heapsite: the live blocks by owner.
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename } from 'node:path'
import { smapsAt } from './smapsat.mjs'
const [program, plain, owners, out] = process.argv.slice(2)
const W = process.env.BENCH_WORK, ROOT = process.env.BENCH_DIR, NODE = process.env.BENCH_NODE || 'node', TREE = process.env.TREE
mkdirSync(out, { recursive: true })
const so = `${W}/heapsite.so`
if (spawnSync('gcc', ['-O2', '-fPIC', '-shared', '-o', so, `${ROOT}/harness/heapsite.c`, '-lpthread'], { stdio: 'inherit' }).status !== 0) process.exit(2)
let seq = 0
async function run(label, prefix, bin) {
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
    const p = spawn(prefix[0], prefix.slice(1), { cwd: TREE, env: { ...process.env, ZAPO_BENCH_STORE: store, ZAPO_BENCH_JSON: '1', SCR_HEAP_TRIM_STAT: '1' }, stdio: ['ignore', 'pipe', 'ignore'] })
    const armed = new Set()
    p.stdout.on('data', (d) => {
      for (const [n, tag] of [[1, 'before'], [2, 'after']]) if (!armed.has(n) && d.toString().includes(`@@IDLE ${tag} begin`)) {
        armed.add(n)
        setTimeout(() => { try { console.log(`IDLEAT ${n} ${smapsAt(p.pid, basename(bin))} [run ${label}]`) } catch (e) { console.log(String(e)) } if (label !== 'A') p.kill('SIGUSR2') }, 6000)
      }
    })
    const code = await new Promise((res) => p.on('exit', res))
    console.log(`run ${label}: exit=${code} idle points=${armed.size}`)
  }
}
const env = (bin, dump, extra) => ['env', `LD_PRELOAD=${so}`, `HS_ONLY=${basename(bin)}`, `HS_OUT=${dump}`, 'HS_SIG=1', ...extra, bin]
await run('A', [plain], plain)
await run('B', env(plain, `${out}/idle-shipped.txt`, ['HS_PIN=1']), plain)
await run('C', env(owners, `${out}/idle-owners.txt`, ['SCR_CYCLE_ARENA=0']), owners)
for (const [name, bin] of [['idle-shipped', plain], ['idle-owners', owners]]) for (const n of [1, 2]) {
  const dump = `${out}/${name}.txt.${n}`
  console.log(`\n=== IDLE HEAP ${program} ${name} state ${n} (${n === 1 ? 'connected, before traffic' : 'after all traffic'})`)
  if (!existsSync(dump)) { console.log('no dump'); continue }
  const r = spawnSync('python3', [`${ROOT}/harness/heapsite.py`, bin, dump], { maxBuffer: 1 << 28, env: { ...process.env, HS_FRAMES: '6' } })
  console.log(r.stdout.toString() + r.stderr.toString().slice(-3000))
}
