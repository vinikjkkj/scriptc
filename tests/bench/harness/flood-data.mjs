// flood-data.mjs <program> (LAB, viewlayout): is what the drain leaves in the store the same, whoever drained? env: LAB_SIZE, LAB_ARMS, LAB_TOTAL, LAB_WARM_FRAMES, LAB_PACE_MS
// Full speed (LAB_PACE_MS unset): dump the store after the drain and a quiet 15 s and compare arm with arm. Paced: count writes by key kind between two frames.
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { sleep } from './flood-lib.mjs'
const program = process.argv[2]
const ROOT = process.env.BENCH_DIR, NODE = process.env.BENCH_NODE || 'node', TREE = process.env.TREE
const req = createRequire(process.env.ZB_APP + '/package.json')
const store = program.replace('messaging-', ''), SIZE = Number(process.env.LAB_SIZE), PACE = Number(process.env.LAB_PACE_MS || 0)
const TOTAL = Number(process.env.LAB_TOTAL), WARM = Number(process.env.LAB_WARM_FRAMES)
const sqlite = `${process.env.BENCH_WORK}/arm.sqlite`
const redisOpts = { host: '127.0.0.1', port: 6379 }

async function redisDump() {
  const { Redis } = req('ioredis'); const r = new Redis(redisOpts)
  const keys = []
  let cur = '0'
  do { const [c, ks] = await r.scan(cur, 'COUNT', 2000); cur = c; keys.push(...ks) } while (cur !== '0')
  const out = {}
  for (let i = 0; i < keys.length; i += 500) {
    const part = keys.slice(i, i + 500)
    const types = await Promise.all(part.map((k) => r.type(k)))
    const vals = await Promise.all(part.map((k, j) => (types[j] === 'hash' ? r.hgetall(k) : types[j] === 'string' ? r.get(k) : types[j] === 'set' ? r.smembers(k).then((x) => x.sort()) : types[j] === 'zset' ? r.zrange(k, 0, -1) : types[j] === 'list' ? r.lrange(k, 0, -1) : Promise.resolve(types[j]))))
    part.forEach((k, j) => { out[k] = { type: types[j], v: vals[j] } })
  }
  await r.quit()
  return out
}
// every key starts with the run's random prefix, bench_<a>_<b>_redis_
const bare = (k) => k.replace(/^bench_[^:]*?_redis_/, '')
const kindOf = (k) => k.split(':')[0]
const ID = /3EB0[0-9A-F]{8,}/
const idless = (k) => k.replace(/3EB0[0-9A-F]{8,}/g, '<id>')

async function counters() {
  if (store === 'postgres') {
    const pg = req('pg'); const c = new pg.Client({ host: '127.0.0.1', port: 5432, user: 'postgres', password: 'x', database: 'zapo_test' }); await c.connect()
    const snap = async () => { const out = {}; for (const x of (await c.query('SELECT relname, n_tup_ins AS i, n_tup_upd AS u, n_tup_del AS d FROM pg_stat_user_tables')).rows) { const t = x.relname.replace(/^bench_.*?_pg_/, ''); for (const op of ['i', 'u', 'd']) if (Number(x[op])) out[`${op} ${t}`] = Number(x[op]) } return out }
    let a
    return { async begin() { a = await snap() }, async end() { await sleep(11000); const b = await snap(); await c.end(); return Object.fromEntries(Object.keys(b).map((k) => [k, b[k] - (a[k] ?? 0)])) } }
  }
  if (store === 'sqlite') {
    let c
    return {
      async begin() {
        const S = req('better-sqlite3'); c = new S(sqlite, { timeout: 10000 })
        c.exec('CREATE TABLE lab_count(t text)')
        for (const { name } of c.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT IN ('lab_count') AND name NOT LIKE 'sqlite_%'").all()) for (const op of ['INSERT', 'UPDATE', 'DELETE']) c.exec(`CREATE TRIGGER "lab_${op}_${name}" AFTER ${op} ON "${name}" BEGIN INSERT INTO lab_count VALUES ('${op[0].toLowerCase()} ${name}'); END`)
      },
      async end() { const out = Object.fromEntries(c.prepare('SELECT t, count(*) AS n FROM lab_count GROUP BY t').all().map((x) => [x.t, x.n])); c.close(); return out }
    }
  }
  const { Redis } = req('ioredis'); const r = new Redis(redisOpts)
  const seen = []; let mon
  return {
    async begin() { mon = await r.monitor(); mon.on('monitor', (_t, args) => seen.push([args[0].toLowerCase(), args[1] ?? ''])) },
    async end() {
      await sleep(3000); mon.disconnect(); await r.quit()
      const out = {}
      for (const [c, k] of seen) { const key = `${c} ${k ? kindOf(bare(k)) : '-'}`; out[key] = (out[key] ?? 0) + 1 }
      return out
    }
  }
}

const results = {}
for (const arm of process.env.LAB_ARMS.split(',')) {
  if (spawnSync(NODE, [`${ROOT}/harness/resetdb.mjs`, store], { stdio: 'inherit' }).status !== 0) process.exit(3)
  if (store === 'sqlite') for (const x of ['', '-wal', '-shm']) rmSync(sqlite + x, { force: true })
  const node = arm.startsWith('node'), out = `${process.env.BENCH_WORK}/flood-${arm}.txt`
  rmSync(out, { force: true })
  rmSync(`${process.env.BENCH_WORK}/drop-active`, { force: true })
  const env = { ...process.env, ...(store === 'sqlite' ? { ZAPO_BENCH_SQLITE_PATH: sqlite } : {}), LAB_DROP: arm === 'node-drop' ? '1' : '', ZAPO_BENCH_STORE: store, ZAPO_BENCH_JSON: '1', ZAPO_BENCH_VERBOSE: '1', ZAPO_BENCH_PREKEY_TIMEOUT_MS: '600000',
    LAB_CHAT: 'est', LAB_DIR: 'recv', LAB_IDLE_S: '0', LAB_AFTER_S: '0', LAB_WARM: '40', LAB_SETTLE_S: '5', LAB_WIN_S: '165', LAB_GAP: '170000', LAB_FLOOD_S: '30', LAB_BACKLOG: '2000', LAB_FLOOD_OUT: out,
    ZAPO_BENCH_CONTACTS: '5', ZAPO_BENCH_SCENARIOS: 'send_1to1,recv_1to1' + (SIZE > 1 ? ',send_group' : ''), ...(SIZE > 1 ? { ZAPO_BENCH_GROUPS: '1', ZAPO_BENCH_GROUP_MEMBERS: String(SIZE) } : {}) }
  const p = node ? spawn(NODE, ['--expose-gc', '--import', 'tsx', `packages/fake-server/bench-messaging-${store}/messaging.bench.ts`], { cwd: TREE, env, stdio: ['ignore', 'pipe', 'pipe'] })
    : spawn(process.env.PLAIN_BIN, [], { cwd: TREE, env, stdio: ['ignore', 'pipe', 'pipe'] })
  let exited = null, tail = ''
  for (const s of [p.stdout, p.stderr]) s.on('data', (d) => { tail = (tail + d).slice(-1500) })
  p.on('exit', (c, s) => { exited = c ?? s })
  const flood = () => { let l = []; try { l = readFileSync(out, 'utf8').split('\n').filter(Boolean) } catch {} const v = (l.at(-1) ?? '').split(' '); return { n: l.length, done: v[0] === '@@DONE', rx: +v[1] || 0, pushed: +v[2] || 0 } }
  const wait = async (f, ms) => { const t = Date.now(); while (!f()) { if (exited !== null || Date.now() - t > ms) throw new Error(`${arm}: gave up at ${JSON.stringify(flood())}: ${tail}`); await sleep(20) } }
  try {
    await wait(() => flood().n > 0 && flood().rx >= WARM, 400000)
    let cnt = null
    const rx0 = flood().rx
    const counting = PACE || store !== 'redis' // redis counts by MONITOR, which would slow a full-speed drain
    if (counting) { cnt = await counters(); await cnt.begin() }
    const rx1 = flood().rx
    await wait(() => flood().rx >= TOTAL, 400000)
    const endedAt = Date.now()
    await wait(() => flood().done, 20000)
    if (counting) {
      const c = await cnt.end(), frames = TOTAL - rx1
      results[arm] = { per: Object.fromEntries(Object.entries(c).map(([k, v]) => [k, +(v / frames).toFixed(3)])), frames }
      console.log(`${PACE ? 'P' : 'F'} ${JSON.stringify({ program, size: SIZE, arm, rx: flood().rx, pushed: flood().pushed, from: rx0, frames, per: results[arm].per })}`)
    } else {
      await sleep(15000)
      results[arm] = { endedAt, dump: store === 'redis' ? await redisDump() : null }
      if (store === 'redis' && arm === 'node-drop') console.log(`DROPACTIVE ${existsSync(`${process.env.BENCH_WORK}/drop-active`) ? 'yes' : 'NO'}`)
      console.log(`D ${JSON.stringify({ program, size: SIZE, arm, rx: flood().rx, pushed: flood().pushed, keys: Object.keys(results[arm].dump ?? {}).length })}`)
    }
  } catch (e) { console.log(`DATAFAIL ${arm} ${e.message.replace(/\n/g, ' | ')}`); process.exitCode = 1 }
  if (exited === null) p.kill('SIGTERM') // our own child
  await wait(() => exited !== null, 20000).catch(() => {})
}

// ---- compare the dumps ----
if (!PACE && store === 'redis' && results.ours && results.node) {
  const view = {}
  for (const [arm, r] of Object.entries(results)) {
    const v = (view[arm] = { keys: {}, kinds: {}, texts: {}, lag: {} })
    const byId = {}
    for (const [k, e] of Object.entries(r.dump)) {
      const s = bare(k), kind = kindOf(s), id = s.match(ID)?.[0]
      const K = (v.kinds[kind] ??= { keys: 0, fields: {} })
      K.keys++
      if (e.type === 'hash') for (const [f, val] of Object.entries(e.v)) K.fields[f] = (K.fields[f] ?? 0) + 1
      if (id) {
        const g = (byId[id] ??= {})
        if (e.type === 'hash') for (const [f, val] of Object.entries(e.v)) g[`${idless(s)}.${f}`] = idless(String(val))
        else g[idless(s)] = idless(JSON.stringify(e.v))
      } else v.keys[s] = e.type === 'zset' ? { type: e.type, v: `${e.v.length} members` } : e
      for (const m of JSON.stringify(e.v).matchAll(/flood (\d+)/g)) v.texts[m[1]] = (v.texts[m[1]] ?? 0) + 1
      if (kind === 'contact' && e.type === 'hash') for (const [f, val] of Object.entries(e.v)) if (/updated/i.test(f)) v.lag[s] = r.endedAt - Number(val)
    }
    // a message's keys carry its random id: pair the arms by the text the sender put in it
    for (const g of Object.values(byId)) {
      const t = JSON.stringify(g).match(/flood (\d+)/)?.[1]
      if (t) v.keys[`text:${t}`] = { type: 'hash', v: g }
    }
  }
  const O = view.ours, A = view['ours-aa']
  const texts = (x) => Object.keys(x.texts).length
  for (const [arm, v] of Object.entries(view)) console.log(`KINDS ${arm} flood-texts=${texts(v)} ${Object.entries(v.kinds).sort().map(([k, x]) => `${k}:${x.keys}{${Object.entries(x.fields).sort().map(([f, n]) => `${f}=${n}`).join(',')}}`).join(' ')}`)
  for (const [arm, v] of Object.entries(view)) console.log(`LAG ${arm} contact last-write ms before the drain ended: ${Object.entries(v.lag).map(([k, l]) => `${k.split(':').pop()}=${l}`).join(' ')}`)
  for (const other of Object.keys(view).filter((a) => a !== 'ours')) {
    const N = view[other], missing = [], extra = [], differ = []
    let compared = 0, excluded = 0
    const skipped = {}
    for (const k of new Set([...Object.keys(O.keys), ...Object.keys(N.keys)])) {
      const a = O.keys[k], b = N.keys[k]
      if (!a) { missing.push(k); continue }
      if (!b) { extra.push(k); continue }
      const fa = a.type === 'hash' ? a.v : { '': a.v }, fb = b.type === 'hash' ? b.v : { '': b.v }
      const faa = A?.keys[k] ? (A.keys[k].type === 'hash' ? A.keys[k].v : { '': A.keys[k].v }) : null
      for (const f of new Set([...Object.keys(fa), ...Object.keys(fb)])) {
        if (fa[f] === undefined || fb[f] === undefined) { differ.push(`${k}.${f} only in ${fa[f] === undefined ? other : 'ours'}`); continue }
        // a value that differs between two runs of one binary depends on time or chance
        if (faa && other !== 'ours-aa' && JSON.stringify(faa[f]) !== JSON.stringify(fa[f])) { excluded++; const n = `${kindOf(k)}.${f}`.replace(/pk:.*?:\d+/, 'pk'); skipped[n] = (skipped[n] ?? 0) + 1; continue }
        compared++
        if (JSON.stringify(fa[f]) !== JSON.stringify(fb[f])) differ.push(`${k}.${f}`)
      }
    }
    console.log(`SKIPPED ${other} ${Object.entries(skipped).sort((x, y) => y[1] - x[1]).slice(0, 14).map(([n, c]) => `${n}=${c}`).join(' ').slice(0, 700)}`)
    const gone = Object.keys(N.texts).filter((t) => !O.texts[t]).length
    console.log(`CMP ours vs ${other}: fields equal-checked=${compared} run-dependent=${excluded} keys-missing-on-ours=${missing.length} keys-only-on-ours=${extra.length} fields-different=${differ.length} texts-missing-on-ours=${gone} texts ${texts(O)}|${texts(N)} :: ${[...missing.slice(0, 4).map((k) => 'missing ' + k), ...extra.slice(0, 4).map((k) => 'extra ' + k), ...differ.slice(0, 8)].join(' ; ').slice(0, 900)}`)
  }
}
