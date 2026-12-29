// codec-msg.mjs (LAB, agentreq): viewlayout's messaging-sqlite binaries (base | h | e | base2) and Node, a fixed 20,000 frames of backlog each
import { spawn, spawnSync } from 'node:child_process'
import { readFileSync, rmSync } from 'node:fs'
import { sample, sleep } from './flood-lib.mjs'
const NODE = process.env.BENCH_NODE || 'node', TREE = process.env.TREE
const PROG = process.argv[2], STORE = PROG.replace('messaging-', '')
const W = Number(process.env.LAB_BACKLOG), REP = Number(process.env.REP), WARM = 4000, TOTAL = 20000
const BINS = { c: process.env.C_BIN, c2: process.env.C_BIN, llvm: process.env.L_BIN, plant: process.env.C_BIN }
const arms = process.env.LAB_ARMS.split(',')
for (const arm of arms.map((_, i) => arms[(i + REP - 1) % arms.length])) {
  const out = `${process.env.BENCH_WORK}/flood-${arm}.txt`
  rmSync(out, { force: true })
  if (spawnSync(NODE, [`${process.env.BENCH_DIR}/harness/resetdb.mjs`, STORE], { stdio: 'inherit' }).status !== 0) process.exit(3)
  const node = arm === 'node'
  const env = { ...process.env, ZAPO_BENCH_STORE: STORE, ...(arm === 'plant' ? { LD_PRELOAD: process.env.LAB_PLANT, LAB_PLANT_US: '20000' } : {}), ZAPO_BENCH_JSON: '1', ZAPO_BENCH_VERBOSE: '1', ZAPO_BENCH_PREKEY_TIMEOUT_MS: '600000', ZAPO_BENCH_CONTACTS: '5', ZAPO_BENCH_SCENARIOS: 'send_1to1,recv_1to1',
    LAB_CHAT: 'est', LAB_DIR: 'recv', LAB_IDLE_S: '0', LAB_AFTER_S: '0', LAB_WARM: '40', LAB_SETTLE_S: '5', LAB_WIN_S: '100', LAB_GAP: '110000', LAB_SIZE: '1', LAB_TOTAL: String(TOTAL), LAB_FLOOD_OUT: out }
  const p = node ? spawn(NODE, ['--expose-gc', '--import', 'tsx', `packages/fake-server/bench-messaging-${STORE}/messaging.bench.ts`], { cwd: TREE, env, stdio: ['ignore', 'pipe', 'pipe'] })
    : spawn(BINS[arm], [], { cwd: TREE, env, stdio: ['ignore', 'pipe', 'pipe'] })
  let exited = null, tail = '', full = 0
  for (const s of [p.stdout, p.stderr]) s.on('data', (d) => { const t = String(d); if (/frame handler queue is full/.test(t)) full++; tail = (tail + t).slice(-2000) })
  p.on('exit', (c, s) => { exited = c ?? s })
  const flood = () => {
    let l = []
    try { l = readFileSync(out, 'utf8').split('\n').slice(0, -1) } catch {}
    const v = (l.at(-1) ?? '').split(' ')
    return { n: l.length, done: v[0] === '@@DONE', rx: +v[1] || 0, pushed: +v[2] || 0, blocked: +v[3] || 0, err: v[5] ?? '', enc: +v[6] || 0 }
  }
  let first = null, firstRx = 0, last = null, lastRx = 0
  const until = Date.now() + 600000
  while (Date.now() < until && exited === null && last === null) {
    const f = flood()
    if (first === null && f.rx >= WARM) { first = sample(p.pid); firstRx = f.rx }
    if (f.rx >= TOTAL) { last = sample(p.pid); lastRx = f.rx }
    if (f.done && f.rx < TOTAL) break
    await sleep(10)
  }
  for (let i = 0; i < 100 && !flood().done && exited === null; i++) await sleep(100)
  for (let i = 0; i < 1500 && exited === null; i++) await sleep(100)
  if (exited === null) p.kill('SIGTERM') // our own child
  const f = flood()
  let m = {}
  if (first && last) { const frames = lastRx - firstRx, wall = last.at - first.at; m = { frames, cpuMsFrame: (last.cpu - first.cpu) / frames, perS: frames / wall * 1000, core: (last.cpu - first.cpu) / wall, minfltPerFrame: (last.minflt - first.minflt) / frames, peakKb: last.hwm } }
  const ok = !!(first && last) && full === 0 && !f.err && f.rx === TOTAL && f.pushed === TOTAL && f.enc === TOTAL
  console.log('F ' + JSON.stringify({ program: PROG, size: 1, backlog: W, rep: REP, arm, ok, exited, rx: f.rx, pushed: f.pushed, queueFull: full, closed: f.err, blockedMs: f.blocked, enc: { recv_msg: f.enc }, ...m }))
  if (!ok) { console.log(`INVALID arm=${arm} exit=${exited} tail=${tail.slice(-900).replace(/\n/g, ' | ')}`); process.exitCode = 1 }
}
process.exit(process.exitCode ?? 0)
