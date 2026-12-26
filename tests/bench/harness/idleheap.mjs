// idleheap.mjs <program> <plain-bin> <owners-bin> <out-dir> (LAB): the live heap connected and idle, before any traffic, by owner. heapsite takes its
// snapshot on SIGUSR2; the owners build runs with the cycle arena off, so that every object is one malloc with its own stack.
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename } from 'node:path'
const [program, , owners, out] = process.argv.slice(2)
const W = process.env.BENCH_WORK, ROOT = process.env.BENCH_DIR, NODE = process.env.BENCH_NODE || 'node', TREE = process.env.TREE
mkdirSync(out, { recursive: true })
const so = `${W}/heapsite.so`
if (spawnSync('gcc', ['-O2', '-fPIC', '-shared', '-o', so, `${ROOT}/harness/heapsite.c`, '-lpthread'], { stdio: 'inherit' }).status !== 0) process.exit(2)
const dump = `${out}/idle-heap.txt`
const prefix = ['env', `LD_PRELOAD=${so}`, `HS_ONLY=${basename(owners)}`, `HS_OUT=${dump}`, 'HS_SIG=1', 'SCR_CYCLE_ARENA=0', owners]
if (program === 'rest') {
  const req = createRequire(process.env.ZB_APP + '/package.json')
  const mysql = req('mysql2/promise')
  const db = 'zapo_idle'
  const c = await mysql.createConnection({ host: process.env.ZAPO_TEST_MYSQL_HOST ?? '127.0.0.1', port: Number(process.env.ZAPO_TEST_MYSQL_PORT ?? 3306), user: 'root', password: process.env.ZAPO_TEST_MYSQL_PASSWORD ?? '' })
  await c.query(`DROP DATABASE IF EXISTS ${db}`); await c.query(`CREATE DATABASE ${db}`); await c.end()
  const env = { ...process.env, RR_OUT: `${out}/${db}`, RR_APPDIR: `${W}/rest`, RR_DBPORT: process.env.ZAPO_TEST_MYSQL_PORT ?? '3306', ZAPO_FAKE_SERVER: `${TREE}/packages/fake-server`, RR_HS_SIG: '1' }
  const r = spawnSync(NODE, ['--import', 'tsx', `${ROOT}/rest/arm.mts`, 'arm', db, ...prefix], { cwd: TREE, env, maxBuffer: 1 << 28, timeout: 900e3 })
  console.log(`scenario exit=${r.status} ${r.stdout.toString().trim().split('\n').pop()}`)
} else {
  const store = program.replace('messaging-', '')
  if (spawnSync(NODE, [`${ROOT}/harness/resetdb.mjs`, store], { stdio: 'inherit' }).status !== 0) process.exit(3)
  const p = spawn(prefix[0], prefix.slice(1), { cwd: TREE, env: { ...process.env, ZAPO_BENCH_STORE: store, ZAPO_BENCH_JSON: '1' }, stdio: ['ignore', 'pipe', 'ignore'] })
  let armed = false
  p.stdout.on('data', (d) => {
    if (!armed && d.toString().includes('@@IDLE before begin')) {
      armed = true
      setTimeout(() => { try { console.log('rss at signal: ' + readFileSync(`/proc/${p.pid}/status`, 'utf8').match(/VmRSS:\s+\d+ kB/)?.[0]) } catch {} p.kill('SIGUSR2') }, 4000)
    }
  })
  const code = await new Promise((res) => p.on('exit', res))
  console.log(`scenario exit=${code} signalled=${armed}`)
}
console.log(`\n=== IDLE HEAP OWNERS ${program} (connected, before traffic)`)
const r = spawnSync('python3', [`${ROOT}/harness/heapsite.py`, owners, dump], { maxBuffer: 1 << 28, env: { ...process.env, HS_FRAMES: '6' } })
console.log(r.stdout.toString() + r.stderr.toString().slice(-3000))
