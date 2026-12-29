// rs-msg.mjs <program> (LAB, agentreq): ours | node | ours, one process each. env: L_BIN, REP, LAB_PLANT
import { spawn, spawnSync } from 'node:child_process'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { sleep } from './flood-lib.mjs'
const program = process.argv[2], store = program.replace('messaging-', ''), REP = Number(process.env.REP)
const ROOT = process.env.BENCH_DIR, NODE = process.env.BENCH_NODE || 'node', TREE = process.env.TREE, W = process.env.BENCH_WORK
const three = ['ours', 'node', 'ours2']
const arms = ['prime', ...three.map((_, i) => three[(i + REP - 1) % 3]), ...(REP === 1 ? ['plant'] : [])]
for (const arm of arms) {
  if (spawnSync(NODE, [`${ROOT}/harness/resetdb.mjs`, store], { stdio: 'inherit' }).status !== 0) process.exit(3)
  const out = `${W}/rs-${arm}.jsonl`, pidf = `${W}/rs-${arm}.pid`, node = arm === 'node' || arm === 'prime'
  rmSync(out, { force: true })
  const TOTAL = arm === 'prime' ? 100 : arm === 'plant' ? 20000 : Number(process.env.LAB_TOTAL || 100000)
  const env = { ...process.env, ZAPO_BENCH_STORE: store, ZAPO_BENCH_JSON: '1', ZAPO_BENCH_VERBOSE: '1', ZAPO_BENCH_PREKEY_TIMEOUT_MS: '600000', ZAPO_BENCH_CONTACTS: '5', ZAPO_BENCH_SCENARIOS: 'send_1to1,recv_1to1',
    LAB_CHAT: 'est', LAB_DIR: 'recv', LAB_IDLE_S: '0', LAB_AFTER_S: '0', LAB_WARM: '0', LAB_SETTLE_S: '0', LAB_WIN_S: '100', LAB_GAP: '2000000', LAB_TOTAL: String(TOTAL), LAB_FLOOD_OUT: out, LAB_PID_FILE: pidf,
    ...(arm === 'plant' ? { LD_PRELOAD: process.env.LAB_PLANT, LAB_PLANT_US: '20000' } : {}) }
  writeFileSync(pidf, '0')
  const p = node ? spawn(NODE, ['--expose-gc', '--import', 'tsx', `packages/fake-server/bench-messaging-${store}/messaging.bench.ts`], { cwd: TREE, env, stdio: ['ignore', 'pipe', 'pipe'] })
    : spawn(process.env.L_BIN, [], { cwd: TREE, env, stdio: ['ignore', 'pipe', 'pipe'] })
  writeFileSync(pidf, String(p.pid))
  let exited = null, tail = '', full = 0
  for (const s of [p.stdout, p.stderr]) s.on('data', (d) => { const t = String(d); if (/frame handler queue is full/.test(t)) full++; tail = (tail + t).slice(-2000) })
  p.on('exit', (c, s) => { exited = c ?? s })
  const rows = () => { try { return readFileSync(out, 'utf8').split('\n').slice(0, -1).map((l) => JSON.parse(l)) } catch { return [] } }
  const until = Date.now() + 900000
  while (Date.now() < until && exited === null && !rows().some((r) => r.t === 'end')) await sleep(500)
  const rs = rows()
  if (exited === null) p.kill('SIGTERM') // our own child
  for (let i = 0; i < 100 && exited === null; i++) await sleep(100)
  if (exited === null) p.kill('SIGKILL') // our own child
  if (arm === 'prime') { console.log(`PRIME done=${rs.some((r) => r.t === 'end')}`); continue }
  const done = rs.filter((r) => r.t === 'done')
  const ok = done.length === 2 && full === 0 && done.every((d) => !d.err && d.rx === d.n && d.pushed === d.n && d.enc === d.n)
  console.log('R ' + JSON.stringify({ program, rep: REP, arm, ok, queueFull: full, total: TOTAL, rows: rs.filter((r) => r.t !== 'end') }))
  if (!ok) { console.log(`INVALID arm=${arm} exit=${exited} rows=${JSON.stringify(rs.slice(-3))} tail=${tail.slice(-900).replace(/\n/g, ' | ')}`); process.exitCode = 1 }
}
process.exit(process.exitCode ?? 0)
