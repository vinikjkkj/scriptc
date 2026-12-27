// lab/dynmysql: cyc.mjs REPS STORE base:binary cand:binary. (1) base with the cycle passes on and off, alternating on this one machine; (2) cand (the census
// runtime) once with SCR_CYC_CENSUS=1, per phase; (3) Node once, node:crypto calls per phase.
import { spawn, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { cpus } from 'node:os'
const ROOT = process.env.BENCH_DIR, NODE = process.env.BENCH_NODE || 'node', TREE = process.env.TREE, W = process.env.BENCH_WORK
const [reps, store, ...arms] = process.argv.slice(2)
const bin = (name) => arms.find((a) => a.startsWith(`${name}:`)).slice(name.length + 1)
const env = { ...process.env, ZAPO_BENCH_STORE: store, ZAPO_BENCH_JSON: '1' }
const reset = () => { if (spawnSync(NODE, [`${ROOT}/harness/resetdb.mjs`, store], { stdio: 'inherit' }).status !== 0) process.exit(3) }
const med = (l) => [...l].sort((a, b) => a - b)[l.length >> 1]
const OFF = { SCR_CYCLE_IDLE_PACE: '1', SCR_CYCLE_THRESHOLD: '1000000000' }
console.log(`CPU ${store} ${cpus()[0].model} x${cpus().length}`)
const got = { on: [], off: [] }
for (let rep = 0; rep < Number(reps); rep++) {
  for (const arm of rep % 2 ? ['off', 'on'] : ['on', 'off']) {
    reset()
    const pj = `${W}/result/cyc.${arm}.${rep}.json`
    spawnSync(`${W}/pmon`, ['-o', pj, '--', bin('base')], { cwd: TREE, env: { ...env, ...(arm === 'off' ? OFF : {}) }, stdio: 'ignore', timeout: 3600e3 })
    const p = JSON.parse(readFileSync(pj, 'utf8'))
    got[arm].push(p)
    console.log(`PASSES ${store} ${arm} rep=${rep} exit=${p.exit} cpu_self_ms=${p.cpu_self_ms} cpu_ru_ms=${p.cpu_ru_ms} wall_ms=${p.wall_ms} rss_peak_kb=${p.rss_peak_kb}`)
  }
}
for (const k of ['cpu_self_ms', 'cpu_ru_ms', 'wall_ms', 'rss_peak_kb']) {
  const on = med(got.on.map((p) => p[k])), off = med(got.off.map((p) => p[k]))
  console.log(`PASSESMED ${store} ${k} on=${on} off=${off} off/on=${(off / on).toFixed(4)}`)
}

function run(label, cmd, extra, onLine) {
  reset()
  return new Promise((end) => {
    const p = spawn(cmd[0], cmd.slice(1), { cwd: TREE, env: { ...env, ...extra }, stdio: ['ignore', 'pipe', 'inherit'] })
    let buf = ''
    p.stdout.on('data', (chunk) => {
      buf += chunk
      const lines = buf.split('\n'); buf = lines.pop()
      for (const x of lines) onLine(x)
    })
    p.on('close', (code) => { console.log(`EXIT ${store} ${label} ${code}`); end() })
  })
}

// census: every CEN line between two marks belongs to that phase; the rest is "outside" (login, warm-up, teardown)
const KEYS = ['dh', 'keygen', 'sign', 'verify', 'digest', 'hmac', 'cipher']
let phase = 'outside', last = KEYS.map(() => 0)
const phases = new Map()
const POL = ['k1 N2', 'k1 N4', 'k1 N8', 'k1 N16', 'k2 N2', 'k2 N4', 'k2 N8', 'k2 N16']
const bucket = () => {
  if (!phases.has(phase)) phases.set(phase, { passes: 0, idle: 0, full: 0, v: [0, 0, 0, 0], f: [0, 0, 0, 0], held: [[0, 0], [0, 0], [0, 0]], live: 0, cry: KEYS.map(() => 0), pol: POL.map(() => [0, 0, 0]) })
  return phases.get(phase)
}
await run('census', [bin('cand')], { SCR_CYC_CENSUS: '1' }, (x) => {
  const m = /^\[phase-(begin|end)\] (.+)$/.exec(x)
  if (m) { phase = m[1] === 'begin' ? m[2] : 'outside'; return }
  if (x.startsWith('CENP ')) {
    const n = x.slice(5).split(' ').map(Number)
    bucket().pol.forEach((p, i) => { p[0] += n[3 * i]; p[1] = Math.max(p[1], n[3 * i + 1]); p[2] = Math.max(p[2], n[3 * i + 2]) })
    return
  }
  if (!x.startsWith('CEN ')) return
  const n = x.slice(4).split(' ').map(Number)
  const b = bucket()
  b.passes++; b.idle += n[0]; b.full += n[1]
  for (let i = 0; i < 4; i++) { b.v[i] += n[2 + i]; b.f[i] += n[6 + i] }
  for (let k = 0; k < 3; k++) for (let j = 0; j < 2; j++) b.held[k][j] = Math.max(b.held[k][j], n[10 + 2 * k + j])
  b.live = Math.max(b.live, n[16])
  KEYS.forEach((_, i) => { b.cry[i] += n[17 + i] - last[i]; last[i] = n[17 + i] })
})
for (const [name, b] of phases) {
  console.log(`CENSUS ${store} ${name} passes=${b.passes} idle=${b.idle} full=${b.full} live_max=${b.live} visited=${b.v[0]} freed=${b.f[0]}`)
  for (let k = 1; k <= 3; k++) {
    // a young pass visits v[k]; a full one everything, so the full ones are charged at the mean visit
    const sim = (b.v[k] * (b.passes - b.full) / Math.max(b.passes, 1)) + (b.v[0] * b.full / Math.max(b.passes, 1))
    console.log(`CENSUSK ${store} ${name} k=${k} young_visited=${b.v[k]} (${(100 * b.v[k] / Math.max(b.v[0], 1)).toFixed(1)}%) with_full_passes=${Math.round(sim)} (saving ${(100 * (1 - sim / Math.max(b.v[0], 1))).toFixed(1)}% of visits) freed_left_for_full=${b.f[k]} held_max_objects=${b.held[k - 1][0]} held_max_block_bytes=${b.held[k - 1][1]}`)
  }
  b.pol.forEach(([visits, obj, bytes], i) => console.log(`CENSUSP ${store} ${name} ${POL[i]} visits=${visits} of ${b.v[0]} (saving ${(100 * (1 - visits / Math.max(b.v[0], 1))).toFixed(1)}%) held_max_objects=${obj} held_max_block_bytes=${bytes}`))
  console.log(`CRYPTO ${store} compiled ${name} ${KEYS.map((k, i) => `${k}=${b.cry[i]}`).join(' ')}`)
}

let at = 'outside', prev = {}
await run('node', [NODE, '--require', `${ROOT}/harness/cyccount.cjs`, '--import', 'tsx', `packages/fake-server/bench-messaging-${store}/messaging.bench.ts`], {}, (x) => {
  if (x.startsWith('CRY ')) {
    const now = JSON.parse(x.slice(4))
    console.log(`CRYPTO ${store} node ${at} ${Object.keys(now).map((k) => `${k}=${now[k] - (prev[k] ?? 0)}`).join(' ')}`)
    prev = now
    return
  }
  const m = /^\[phase-(begin|end)\] (.+)$/.exec(x)
  if (m) at = m[1] === 'begin' ? m[2] : 'outside'
})
