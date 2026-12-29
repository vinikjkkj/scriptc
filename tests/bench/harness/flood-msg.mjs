// flood-msg.mjs <program> (LAB, agentreq): one cell of a messaging bench, the arms back to back on one machine. env: LAB_SIZE, LAB_BACKLOG, REP, LAB_ARMS
import { spawn, spawnSync } from 'node:child_process'
import { readFileSync, rmSync } from 'node:fs'
import { dbwatch, measure, measureFixed, sleep } from './flood-lib.mjs'
import { dbOpen } from './dbstat.mjs'
const program = process.argv[2]
const ROOT = process.env.BENCH_DIR, NODE = process.env.BENCH_NODE || 'node', TREE = process.env.TREE
const store = program.replace('messaging-', ''), SIZE = Number(process.env.LAB_SIZE), W = Number(process.env.LAB_BACKLOG), REP = Number(process.env.REP), SECS = 30
const arms = process.env.LAB_ARMS.split(',')
const order = REP % 2 ? arms : [...arms].reverse()
for (const arm of order) {
  if (spawnSync(NODE, [`${ROOT}/harness/resetdb.mjs`, store], { stdio: 'inherit' }).status !== 0) process.exit(3)
  const node = arm.startsWith('node'), perfArm = arm.endsWith('-perf')
  const out = `${process.env.BENCH_WORK}/flood-${arm}.txt`
  rmSync(out, { force: true })
  const TOTAL = Number(process.env.LAB_TOTAL || '0'), WARM = Number(process.env.LAB_WARM_FRAMES || '0')
  const sqlite = `${process.env.BENCH_WORK}/arm.sqlite`
  if (store === 'sqlite') for (const x of ['', '-wal', '-shm']) rmSync(sqlite + x, { force: true })
  const env = { ...process.env, ...(store === 'sqlite' ? { ZAPO_BENCH_SQLITE_PATH: sqlite } : {}), ...(TOTAL ? { LAB_TOTAL: String(TOTAL) } : {}), LAB_PLANT: arm.includes('-plant') ? process.env.LAB_PLANT_N : '0', ...(arm === 'ours-stat' ? { SCR_TEXT_DROP_STAT: '1' } : {}), ZAPO_BENCH_STORE: store, ZAPO_BENCH_JSON: '1', ZAPO_BENCH_VERBOSE: '1', ZAPO_BENCH_PREKEY_TIMEOUT_MS: '600000',
    LAB_CHAT: 'est', LAB_DIR: 'recv', LAB_IDLE_S: '0', LAB_AFTER_S: '0', LAB_WARM: '40', LAB_SETTLE_S: '5', LAB_WIN_S: TOTAL ? '165' : '35', LAB_GAP: TOTAL ? '170000' : '40000', LAB_FLOOD_S: String(SECS), LAB_FLOOD_OUT: out,
    ZAPO_BENCH_CONTACTS: '5', ZAPO_BENCH_SCENARIOS: 'send_1to1,recv_1to1' + (SIZE > 1 ? ',send_group' : ''), ...(SIZE > 1 ? { ZAPO_BENCH_GROUPS: '1', ZAPO_BENCH_GROUP_MEMBERS: String(SIZE) } : {}) }
  const p = node ? spawn(NODE, ['--expose-gc', ...(perfArm ? ['--perf-basic-prof', '--interpreted-frames-native-stack'] : []), '--import', 'tsx', `packages/fake-server/bench-messaging-${store}/messaging.bench.ts`], { cwd: TREE, env, stdio: ['ignore', 'pipe', 'pipe'] })
    : spawn(process.env.PLAIN_BIN, [], { cwd: TREE, env, stdio: ['ignore', 'pipe', 'pipe'] })
  let errs = 0, full = 0, drops = 0, begun = false, exited = null, tail = ''
  const flood = () => {
    let l = []
    try { l = readFileSync(out, 'utf8').split('\n').filter(Boolean) } catch {}
    const v = (l.at(-1) ?? '').split(' ')
    return { n: l.length, done: v[0] === '@@DONE', rx: +v[1] || 0, pushed: +v[2] || 0, blocked: +v[3] || 0, cpu: +v[4] || 0, err: v[5] ?? '' }
  }
  const line = (l) => {
    if (l.startsWith('[textdrop] drop') && begun && !flood().done) drops++
    if (/frame handler queue is full/.test(l)) full++
    if (!l.startsWith('[textdrop]')) tail = (tail + l + '\n').slice(-2000)
    if (/FLOOD|Error:|Error \[|^\s+at /.test(l) && errs < 25) { errs++; console.log('SEEN-LINE ' + l.slice(0, 400)) }
  }
  for (const s of [p.stdout, p.stderr]) { let part = ''; s.on('data', (d) => { const ls = (part + d).split('\n'); part = ls.pop(); ls.forEach(line) }) }
  p.on('exit', (c, s) => { exited = c ?? s })
  const tag = `prog=${program} size=${SIZE} backlog=${W} rep=${REP} arm=${arm}`
  for (let i = 0; i < 6000 && !begun && exited === null; i++) { await sleep(100); begun = flood().n > 0 }
  let m = null
  if (begun && TOTAL) {
    let db = null
    try { db = await dbOpen(store); m = await measureFixed({ pid: p.pid, read: flood, warm: WARM, total: TOTAL, db, dead: () => exited !== null, perfArm, out: `${process.env.BENCH_WORK}/result/perf-${arm}-${SIZE}-${W}`, node }) } catch (e) { console.log(`MEASUREFAIL ${tag} ${e.message}`) }
    try { if (db) { m && (m.rows = await db.rows()); await db.close() } } catch (e) { console.log(`ROWSFAIL ${tag} ${e.message}`) }
  } else if (begun) {
    try { m = await measure({ pid: p.pid, rx: () => flood().rx, ahead: () => { const f = flood(); return f.pushed - f.rx }, srv: () => flood().cpu, db: store === 'mysql' ? await dbwatch('zapo_test') : null, perfArm, out: `${process.env.BENCH_WORK}/result/perf-${arm}-${SIZE}-${W}`, secs: SECS, node }) } catch (e) { console.log(`MEASUREFAIL ${tag} ${e.message}`) }
  }
  for (let i = 0; i < 900 && !flood().done && exited === null; i++) await sleep(100)
  for (let i = 0; i < (TOTAL ? 5 : 100) && exited === null; i++) await sleep(100)
  if (exited === null) p.kill('SIGTERM') // our own child
  const f = flood()
  const ok = m !== null && (!TOTAL || f.rx === TOTAL) && (W === 0 || (full === 0 && !f.err && f.rx === f.pushed))
  console.log('F ' + JSON.stringify({ program, size: SIZE, backlog: W, rep: REP, arm, ok, exited, rx: f.rx, pushed: f.pushed, blockedShare: f.blocked / (SECS * 1000), queueFull: full, closed: f.err, drops: arm === 'ours-stat' ? drops : null, ...(m ?? {}) }))
  if (!ok) { console.log(`INVALID ${tag} exit=${exited} tail=${tail.slice(-800).replace(/\n/g, ' | ')}`); if (!perfArm) process.exitCode = 1 }
}
process.exit(process.exitCode ?? 0)
