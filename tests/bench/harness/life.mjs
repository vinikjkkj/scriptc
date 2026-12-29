// life.mjs <program> <plain-bin> <owners-bin> <out-dir> (LAB, lab/wsagent): one long life per arm, sampled at every quiet point.
// A: the shipped binary (RSS, descriptors). N: Node (heap after gc, RSS, descriptors, active resources). C: the owners build under heapsite
// with the cycle arena off, a forced cycle collection and then a dump of the live blocks at every quiet point.
import { spawn, spawnSync } from 'node:child_process'
import { readlinkSync, statSync, readFileSync, mkdirSync, existsSync, readdirSync, writeFileSync, openSync, readSync, closeSync, rmSync } from 'node:fs'
import { basename } from 'node:path'
import { connect } from 'node:net'
const [program, plain, owners, out] = process.argv.slice(2)
const W = process.env.BENCH_WORK, ROOT = process.env.BENCH_DIR, NODE = process.env.BENCH_NODE || 'node', TREE = process.env.TREE
mkdirSync(out, { recursive: true })
const so = `${W}/heapsite.so`
if (spawnSync('gcc', ['-O2', '-fPIC', '-shared', '-o', so, `${ROOT}/harness/heapsite.c`, '-lpthread'], { stdio: 'inherit' }).status !== 0) process.exit(2)
const preload = `${out}/life-node.mjs`
writeFileSync(preload, `process.on('SIGWINCH', () => { const v8 = process.getBuiltinModule('node:v8'); v8.writeHeapSnapshot(process.env.LIFE_SNAPDIR + '/node-' + (globalThis.lifeSnaps = (globalThis.lifeSnaps ?? 0) + 1) + '.heapsnapshot'); process.stdout.write('LIFESNAP ' + globalThis.lifeSnaps + '\\n') })\nprocess.on('SIGUSR2', () => { globalThis.gc(); globalThis.gc(); const m = process.memoryUsage(); process.stdout.write('LIFENODE heap=' + m.heapUsed + ' ext=' + m.external + ' ab=' + m.arrayBuffers + ' res=' + process.getActiveResourcesInfo().sort().join(',') + '\\n') })\n`)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const until = async (f, ms) => { const t = Date.now(); while (!f() && Date.now() - t < ms) await sleep(100); return f() }
const proc = (pid) => {
  try {
    const s = readFileSync(`/proc/${pid}/status`, 'utf8')
    const get = (k) => Number(new RegExp(`^${k}:\\s+(\\d+)`, 'm').exec(s)?.[1] ?? NaN)
    const fds = readdirSync(`/proc/${pid}/fd`)
    const maps = readFileSync(`/proc/${pid}/maps`, 'utf8').split('\n')
    // 16 MB reservations of the array arena show as PROT_NONE tails: count the mappings and the large reserved ones
    const reserved = maps.filter((l) => { const m = /^([0-9a-f]+)-([0-9a-f]+) ---p/.exec(l); return m !== null && parseInt(m[2], 16) - parseInt(m[1], 16) > 8388608 }).length
    return { rss: get('VmRSS'), anon: get('RssAnon'), maps: maps.length, reserved, threads: get('Threads'), fds: fds.length }
  } catch { return { rss: NaN, threads: NaN, fds: NaN } }
}
const memMaps = (pid) => {
  const out = { m_heap: 0, m_stack: 0, m_anon64m: 0, m_anonbig: 0, m_anon: 0, m_filedirty: 0 }
  let kind = 'm_anon'
  try {
    for (const l of readFileSync(`/proc/${pid}/smaps`, 'utf8').split('\n')) {
      const h = /^([0-9a-f]+)-([0-9a-f]+) \S+ \S+ \S+ \S+\s*(.*)$/.exec(l)
      if (h) {
        const size = parseInt(h[2], 16) - parseInt(h[1], 16)
        kind = h[3] === '[heap]' ? 'm_heap' : h[3].startsWith('[stack') ? 'm_stack' : h[3] !== '' ? 'm_filedirty' : parseInt(h[1], 16) % 67108864 === 0 ? 'm_anon64m' : size >= 8388608 ? 'm_anonbig' : 'm_anon'
        continue
      }
      const a = /^Anonymous:\s+(\d+)/.exec(l)
      if (a) out[kind] += Number(a[1])
    }
  } catch {}
  return out
}
// the files the program holds open that are a database, its log or the log's index
const dbFiles = (pid) => {
  const out = { db_bytes: 0, wal_bytes: 0, shm_bytes: 0, db_files: 0 }
  try {
    const seen = new Set()
    for (const fd of readdirSync(`/proc/${pid}/fd`)) {
      let t = ''
      try { t = readlinkSync(`/proc/${pid}/fd/${fd}`) } catch { continue }
      if (!/\.(db|sqlite3?)(-wal|-shm)?$/.test(t) || seen.has(t)) continue
      seen.add(t)
      let size = 0
      try { size = statSync(`/proc/${pid}/fd/${fd}`).size } catch {}
      if (t.endsWith('-wal')) out.wal_bytes += size
      else if (t.endsWith('-shm')) out.shm_bytes += size
      else { out.db_bytes += size; out.db_files++ }
    }
  } catch {}
  return out
}
// LIFE_MAPS=1: every file mapping by path and permissions, and the runtime's own report of its drops
const fileMaps = (pid) => {
  const out = new Map()
  let cur = null
  try {
    for (const l of readFileSync(`/proc/${pid}/smaps`, 'utf8').split('\n')) {
      const h = /^[0-9a-f]+-[0-9a-f]+ (\S+) \S+ \S+ \S+\s*(.*)$/.exec(l)
      if (h) {
        cur = null
        if (h[2].startsWith('/')) { const k = `${h[2]} ${h[1]}`; if (!out.has(k)) out.set(k, { rss: 0, pclean: 0, pdirty: 0, shared: 0, size: 0 }); cur = out.get(k) }
        continue
      }
      const v = /^(Size|Rss|Private_Clean|Private_Dirty|Shared_Clean|Shared_Dirty):\s+(\d+)/.exec(l)
      if (v && cur) cur[{ Size: 'size', Rss: 'rss', Private_Clean: 'pclean', Private_Dirty: 'pdirty', Shared_Clean: 'shared', Shared_Dirty: 'shared' }[v[1]]] += Number(v[2])
    }
  } catch {}
  return out
}
const firstLine = (f) => { const b = Buffer.alloc(200), fd = openSync(f, 'r'); const n = readSync(fd, b, 0, 200, 0); closeSync(fd); return b.toString('utf8', 0, n).split('\n')[0] }
// redis: the server's own call counts at every quiet point (the size of the prekey marking batch is hset and zrem per cycle)
const redisStats = () => new Promise((resolve) => {
  if (program !== 'messaging-redis') return resolve({})
  let got = ''
  const c = connect(Number(process.env.ZAPO_TEST_REDIS_PORT ?? 16379), process.env.ZAPO_TEST_REDIS_HOST ?? '127.0.0.1', () => c.write('INFO commandstats\r\n'))
  const done = () => { c.destroy(); const out = {}; for (const k of ['smembers', 'hset', 'zrem', 'pexpire']) out[`cmd_${k}`] = Number(new RegExp(`cmdstat_${k}:calls=(\\d+)`).exec(got)?.[1] ?? 0); resolve(out) }
  c.on('data', (d) => { got += d; if (/\r\n\r\n$/.test(got)) done() })
  c.on('error', () => resolve({}))
  setTimeout(done, 1500)
})
const series = {}
// LIFE_SAMPLE_AT=10,26,40 (instrument control): the owners build is collected and dumped at those quiet points only
const sampleAt = process.env.LIFE_SAMPLE_AT ? process.env.LIFE_SAMPLE_AT.split(',').map(Number) : null
const dumpOf = {}
const voided = []
// the two even cycles whose Node heap snapshots are compared
const snapA = 10, snapB = Number(process.env.ZAPO_BENCH_LIFE) - (Number(process.env.ZAPO_BENCH_LIFE) % 2)
process.env.LIFE_SNAPDIR = out
const counts = {}
const note = (arm, cycle, values) => {
  console.log(`LIFE arm=${arm} cycle=${cycle} ${Object.entries(values).map(([k, v]) => `${k}=${v}`).join(' ')}`)
  for (const [k, v] of Object.entries(values)) if (typeof v === 'number') ((series[`${arm}.${k}`] ??= [])[cycle] = v)
}
const store = program.replace('messaging-', '')
// the fake media server's certificate (replaced by ladder-life with one that names 127.0.0.1): both programs trust it the same way
process.env.NODE_EXTRA_CA_CERTS = `${TREE}/packages/fake-server/bench-messaging-${store}/media-ca.pem`
const arms = (process.env.LIFE_ARMS ?? 'N,A,C').split(',')
const dump = `${out}/life-owners.txt`
async function run(arm, cmd, env) {
  if (store !== 'memory' && spawnSync(NODE, [`${ROOT}/harness/resetdb.mjs`, store], { stdio: 'inherit' }).status !== 0) process.exit(3)
  const started = Date.now()
  const p = spawn(cmd[0], cmd.slice(1), { cwd: TREE, env: { ...process.env, ZAPO_BENCH_STORE: store, ZAPO_BENCH_JSON: '1', ...env }, stdio: ['ignore', 'pipe', 'pipe'] })
  let tail = '', err = '', shots = 0, snaps = 0, collected = '', nodeLine = '', busy = Promise.resolve(), errs = 0
  let etail = '', parks = [], symbols = null, mems = [], textDrops = 0, romDrops = 0, lastText = '', atQuiet = [0, 0], fileBefore = NaN
  // the owners build's function at a load offset (LABPARK prints offsets of the frames' resume functions)
  const fnAt = (off) => {
    if (symbols === null) {
      const r = spawnSync('nm', ['-n', '--defined-only', cmd.at(-1)], { maxBuffer: 1 << 28 })
      symbols = (r.stdout?.toString() ?? '').split('\n').map((l) => l.split(' ')).filter((f) => /^[tTwW]$/.test(f[1])).map((f) => [parseInt(f[0], 16), f[2]])
    }
    let lo = 0, hi = symbols.length - 1
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (symbols[m][0] <= off) lo = m; else hi = m - 1 }
    return symbols[lo]?.[1] ?? '?'
  }
  p.stderr.on('data', (d) => {
    const elines = (etail + d.toString()).split('\n'); etail = elines.pop()
    for (const l of elines) {
      if (l.startsWith('LABCOLLECT done')) collected = l
      else if (l.startsWith('LABMEM ')) mems.push(l)
      else if (l.startsWith('[textdrop] ')) { textDrops++; lastText = l }
      else if (l.startsWith('[romdrop] ')) romDrops++
      else if (l.startsWith('LABPARK ')) parks.push(l)
      else if (l.startsWith('LABCOLLECT before')) console.log(`LAB arm=${arm} ${l}`)
      else if (l) err = (err + l + '\n').slice(-4000)
    }
  })
  p.stdout.on('data', (d) => {
    const lines = (tail + d.toString()).split('\n'); tail = lines.pop()
    for (const l of lines) {
      if (l.startsWith('LIFENODE ')) nodeLine = l
      else if (l.startsWith('LIFESNAP ')) snaps = Number(l.slice(9))
      else if (l.startsWith('@@LIFEERR') && ++errs <= 20) console.log(`${l} [arm ${arm}]`)
      else if (l.startsWith('@@LIFE end')) console.log(`${l} [arm ${arm}]`)
      const m = /^@@LIFE (\d+) quiet (.*)/.exec(l)
      if (!m) continue
      const cycle = Number(m[1])
      ;(counts[arm] ??= [])[cycle] = m[2]
      const dropsAtQuiet = [textDrops, romDrops]
      busy = busy.then(async () => {
        await sleep(2500)
        const s = { ...proc(p.pid), ...(await redisStats()) }
        if (process.env.LIFE_MAPS === '1' && arm === 'A') {
          const maps = fileMaps(p.pid)
          const file = [...maps.values()].reduce((t, m) => t + m.rss, 0)
          s.filerss = file
          s.textdrops = textDrops - dropsAtQuiet[0]
          s.romdrops = romDrops - dropsAtQuiet[1]
          if (cycle % 10 === 0 || Math.abs(file - fileBefore) >= 512) {
            console.log(`MAPAT cycle=${cycle} file_rss=${file} text_drops_total=${textDrops} rom_drops_total=${romDrops} last: ${lastText}`)
            for (const [k, m] of [...maps].sort((a, b) => b[1].rss - a[1].rss)) if (m.rss >= 32) console.log(`MAP|${cycle}|rss=${m.rss}|pclean=${m.pclean}|pdirty=${m.pdirty}|shared=${m.shared}|size=${m.size}|${k}`)
          }
          fileBefore = file
        }
        if (process.env.LIFE_MEM === '1') {
          Object.assign(s, memMaps(p.pid), dbFiles(p.pid))
          if (arm === 'A') {
            mems = []
            p.kill('SIGPWR')
            if (!(await until(() => mems.includes('LABMEM done'), 5000))) console.log(`life: no memory figures at cycle ${cycle}`)
            const malloc = mems.find((l) => l.startsWith('LABMEM malloc ')) ?? ''
            for (const k of ['arena', 'mmapped', 'inuse', 'free', 'top', 'freechunks']) s[`h_${k}`] = Number(new RegExp(` ${k}=(\\d+)`).exec(malloc)?.[1] ?? NaN)
            const dbs = mems.filter((l) => l.startsWith('LABMEM db='))
            s.sq_conns = dbs.length
            for (const k of ['cache', 'schema', 'stmt']) s[`sq_${k}`] = dbs.reduce((t, l) => t + Number(new RegExp(` ${k}=(\\d+)`).exec(l)?.[1] ?? 0), 0)
            if ([1, 15, 30, 60, 90].includes(cycle)) for (const l of mems) if (l !== 'LABMEM done') console.log(`LABMEMAT cycle=${cycle} ${l.slice(7)}`)
          }
        }
        // the same quiet point sampled again later, nothing sent to the program: a delayed return shows here
        let waited = 2500
        for (const at of (process.env.LIFE_LATE ?? '').split(',').filter(Boolean).map(Number)) {
          await sleep(at - waited)
          waited = at
          { const q = proc(p.pid); s[`rss${at / 1000}s`] = q.rss; s[`anon${at / 1000}s`] = q.anon }
        }
        if (arm === 'N') {
          nodeLine = ''
          p.kill('SIGUSR2')
          await until(() => nodeLine !== '', 3000)
          const g = (k) => Number(new RegExp(`${k}=(\\d+)`).exec(nodeLine)?.[1] ?? NaN)
          note(arm, cycle, { ...s, live: g('heap') + g('ext'), heap: g('heap'), ext: g('ext'), res: (/res=(\S*)/.exec(nodeLine)?.[1] ?? '').split(',').length })
          if (cycle === snapA || cycle === snapB) {
            const n = snaps + 1
            p.kill('SIGWINCH')
            if (!(await until(() => snaps === n, 30000))) console.log(`life: no heap snapshot at cycle ${cycle}`)
          }
        } else if (arm === 'C' && sampleAt && !sampleAt.includes(cycle)) {
          note(arm, cycle, s)
        } else if (arm === 'C') {
          let liveBefore = NaN, blocksBefore = NaN
          if (process.env.LIFE_BEFORE === '1') {
            const b = shots + 1
            p.kill('SIGUSR2')
            if (await until(() => existsSync(`${dump}.${b}`), 3500)) { shots = b; await sleep(200); liveBefore = Number(firstLine(`${dump}.${b}`).split(' ')[1]) }
          }
          collected = ''
          parks = []
          p.kill('SIGURG')
          await until(() => collected !== '', 3000)
          let parked = NaN, sole = NaN
          for (const l of parks) {
            const t = /^LABPARK total parked=(\d+) sole=(\d+)/.exec(l)
            if (t) { parked = Number(t[1]); sole = Number(t[2]); continue }
            const f = /^LABPARK fn=(\d+) parked=(\d+) sole=(\d+)/.exec(l)
            if (f) console.log(`LIFEPARK cycle=${cycle} parked=${f[2]} sole=${f[3]} fn=${fnAt(Number(f[1]))}`)
          }
          const n = shots + 1
          p.kill('SIGUSR2')
          const ok = await until(() => existsSync(`${dump}.${n}`), 3500)
          if (ok) { shots = n; dumpOf[cycle] = n }
          const g = (k) => Number(new RegExp(` ${k}=(\\d+)`).exec(collected)?.[1] ?? NaN)
          note(arm, cycle, { ...s, live: ok ? Number(firstLine(`${dump}.${n}`).split(' ')[1]) : NaN, cycweight: g('live'), parked, sole, liveBefore, freed: g('freed'), blocks: ok ? readFileSync(`${dump}.${n}`, 'utf8').split('\n').reduce((t, l) => (l.startsWith('S ') ? t + Number(l.split(' ')[2]) : t), 0) : NaN, timers: g('timers'), dump: ok ? `#${n}` : 'none' })
        } else if (arm === 'A' && process.env.LIFE_COLLECT_A === '1') {
          // the same quiet point twice: as shipped, then after one forced full collection
          collected = ''
          p.kill('SIGURG')
          await until(() => collected !== '', 10000)
          await sleep(1000)
          const g = (k) => Number(new RegExp(` ${k}=(\\d+)`).exec(collected)?.[1] ?? NaN)
          const after = proc(p.pid)
          note(arm, cycle, { ...s, rssAfter: after.rss, anonAfter: after.anon, freed: g('freed'), passes: g('pass'), weightAfter: g('live') })
        } else note(arm, cycle, s)
      })
    }
  })
  const code = await new Promise((res) => p.on('exit', res))
  await busy
  console.log(`LIFERUN arm=${arm} exit=${code} secs=${Math.round((Date.now() - started) / 1000)} errors=${errs}`)
  if (code !== 0 || errs !== 0) voided.push(`arm ${arm}: exit=${code} errors=${errs}`)
  if ((counts[arm] ?? []).length !== Number(process.env.ZAPO_BENCH_LIFE) + 1) voided.push(`arm ${arm}: ${(counts[arm] ?? []).length} quiet points`)
  for (const l of err.split('\n')) if (/vm/i.test(l) && /arr/i.test(l)) console.log(`ARRVM arm=${arm} ${l}`)
  if (code !== 0) console.log(err.split('\n').slice(-30).join('\n'))
}
const nodeCmd = [NODE, '--expose-gc', '--import', preload, '--import', 'tsx', `packages/fake-server/bench-messaging-${store}/messaging.bench.ts`]
if (arms.includes('N')) await run('N', nodeCmd, {})
if (arms.includes('A')) await run('A', [plain], { ...(process.env.LIFE_COLLECT_A === '1' ? { SCR_LAB_COLLECT: '1' } : {}), ...(process.env.LIFE_MEM === '1' ? { SCR_LAB_MEM: '1' } : {}), ...(process.env.LIFE_MAPS === '1' ? { SCR_TEXT_DROP_STAT: '1' } : {}) })
if (arms.includes('C')) await run('C', ['env', `LD_PRELOAD=${so}`, `HS_ONLY=${basename(owners)}`, `HS_OUT=${dump}`, 'HS_SIG=1', ...(process.env.LIFE_HOLD === '1' ? ['HS_HOLD=1'] : []), 'SCR_CYCLE_ARENA=0', 'SCR_LAB_COLLECT=1', owners], {})

// every arm must have delivered the same events at every quiet point, or a low number is lost messages
for (const arm of ['A', 'C'].filter((a) => arms.includes(a) && arms.includes('N'))) {
  const bad = (counts.N ?? []).findIndex((v, c) => v !== counts[arm]?.[c])
  console.log(`LIFECOUNT arm=${arm} vs=N cycles=${(counts[arm] ?? []).length}/${(counts.N ?? []).length} ${bad < 0 && (counts[arm] ?? []).length === (counts.N ?? []).length ? 'equal' : `DIFFER at cycle ${bad}: N[${counts.N?.[bad]}] ${arm}[${counts[arm]?.[bad]}]`} last=[${counts[arm]?.at(-1)}]`)
}

for (const arm of ['A', 'C'].filter((a) => arms.includes(a) && arms.includes('N'))) if (JSON.stringify(counts[arm]) !== JSON.stringify(counts.N)) voided.push(`arm ${arm}: events differ from Node's`)
if (existsSync(`${out}/node-2.heapsnapshot`)) {
  const r = spawnSync('python3', [`${ROOT}/harness/nodediff.py`, `${out}/node-1.heapsnapshot`, `${out}/node-2.heapsnapshot`], { maxBuffer: 1 << 28, env: { ...process.env, LIFE_DCYCLES: String(snapB - snapA) } })
  console.log(`\n=== NODE HEAP cycle ${snapA} to ${snapB}\n` + r.stdout.toString() + r.stderr.toString().slice(-2000))
  rmSync(`${out}/node-1.heapsnapshot`); rmSync(`${out}/node-2.heapsnapshot`)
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

for (const [key, v] of Object.entries(series)) {
  const last = v.length - 1
  if (!/\.(live|blocks|cycweight|rss|anon|maps|reserved|m_\w+|h_\w+|sq_\w+|db_bytes|wal_bytes)$/.test(key)) continue
  for (const [name, lo, step] of [['even-second-half', (last >> 2) * 2, 2], ['first-third', 1, 1], ['last-third', Math.ceil(last * 2 / 3), 1]]) {
    const hi = name === 'first-third' ? Math.floor(last / 3) : last
    const p = []
    for (let c = lo; c <= hi; c += step) if (Number.isFinite(v[c])) p.push([c, v[c]])
    if (p.length < 4) continue
    const n = p.length, mx = p.reduce((a, q) => a + q[0], 0) / n, my = p.reduce((a, q) => a + q[1], 0) / n
    const sxx = p.reduce((a, q) => a + (q[0] - mx) ** 2, 0)
    const b = p.reduce((a, q) => a + (q[0] - mx) * (q[1] - my), 0) / sxx
    const se = Math.sqrt(p.reduce((a, q) => a + (q[1] - my - b * (q[0] - mx)) ** 2, 0) / Math.max(n - 2, 1) / sxx)
    console.log(`ALIGNED ${key} ${name} per_cycle=${b.toFixed(1)} se=${se.toFixed(1)} n=${n}`)
  }
}

// THE JUDGE (stated before the run): a = first even cycle at or after 10, b = last even cycle, m = the even cycle half way. A site (owner chain + allocator)
// GROWS when its blocks or its bytes rise in both halves, a..m and m..b, the smaller rate at least half the larger, and the block total by 8 or more.
const report = (n) => {
  const r = spawnSync('python3', [`${ROOT}/harness/heapsite.py`, owners, `${dump}.${n}`], { maxBuffer: 1 << 28, env: { ...process.env, HS_FRAMES: '4', HS_FLOOR: '0' } })
  return new Map(r.stdout.toString().split('\n').filter((l) => l.startsWith('ROW|')).map((l) => { const f = l.split('|'); return [`${f[3]}|${f[4]}`, [Number(f[1]), Number(f[2])]] }))
}
const cycles = (series['C.rss'] ?? []).length - 1
if (arms.includes('C') && cycles >= 20) {
  const a = 10, b = cycles - (cycles % 2), m = a + 2 * Math.round((b - a) / 4)
  const rows = [a, m, b].map((c) => report(dumpOf[c]))
  const keys = new Set(rows.flatMap((r) => [...r.keys()]))
  const grows = []
  for (const k of keys) {
    const [x, y, z] = rows.map((r) => r.get(k) ?? [0, 0])
    const both = (i) => { const p = (y[i] - x[i]) / (m - a), q = (z[i] - y[i]) / (b - m); return p > 0 && q > 0 && Math.min(p, q) >= Math.max(p, q) / 2 }
    if ((both(0) || both(1)) && z[1] - x[1] >= 8) grows.push([(z[0] - x[0]) / (b - a), (z[1] - x[1]) / (b - a), x, y, z, k])
  }
  console.log(`\nSITERULE cycles a=${a} m=${m} b=${b}: ${keys.size} sites, ${grows.length} grow; ${grows.reduce((t, g) => t + g[0], 0).toFixed(0)} B and ${grows.reduce((t, g) => t + g[1], 0).toFixed(1)} blocks per cycle`)
  // the same sites at every even cycle from a on: filling (a curve that flattens) is told from growing
  const every = []
  for (let c = a; c <= b; c += 2) if (dumpOf[c]) every.push([c, report(dumpOf[c])])
  for (const g of grows.slice().sort((u, v) => v[0] - u[0]).slice(0, 12)) console.log(`SITESERIES|${every.map(([c, r]) => `${c}:${r.get(g[5])?.[1] ?? 0}`).join(' ')}|${g[5].slice(0, 200)}`)
  if (process.env.LIFE_HOLD === '1' && grows.length) {
    const h = spawnSync('python3', [`${ROOT}/harness/holder.py`, owners, `${dump}.${dumpOf[b]}`, ...grows.slice().sort((u, v) => v[1] - u[1]).slice(0, 12).map((g) => g[5].slice(g[5].indexOf('|') + 1))], { maxBuffer: 1 << 28, env: { ...process.env, HS_FRAMES: '4' } })
    console.log(h.stdout.toString() + h.stderr.toString().slice(-2000))
  }
  for (const g of grows.sort((u, v) => v[0] - u[0])) console.log(`SITE|${g[0].toFixed(0)}|${g[1].toFixed(2)}|blocks ${g[2][1]}>${g[3][1]}>${g[4][1]}|${g[5].slice(0, 400)}`)
}

// LIFE_TWOPERIOD=1: sites by the difference of their mean bytes between two windows of whole periods (a periodic store cancels), with every cycle's bytes
if (arms.includes('C') && process.env.LIFE_TWOPERIOD === '1' && cycles >= 30) {
  const all = []
  for (let c = 1; c <= cycles; c++) all[c] = dumpOf[c] ? report(dumpOf[c]) : new Map()
  const span = (lo, n) => Array.from({ length: n }, (_, i) => lo + i)
  const pairs = [[span(13, 6), span(25, 6)]]
  if (cycles >= 60) pairs.push([span(cycles - 35, 12), span(cycles - 11, 12)])
  const keys = new Set(all.flatMap((r) => [...(r?.keys() ?? [])]))
  const mean = (k, w) => w.reduce((t, c) => t + (all[c].get(k)?.[0] ?? 0), 0) / w.length
  const liveOf = (w) => w.reduce((t, c) => t + series['C.live'][c], 0) / w.length
  for (const [u, v] of pairs) {
    const per = (v[0] - u[0])
    const rows = [...keys].map((k) => [mean(k, v) - mean(k, u), k]).sort((p, q) => q[0] - p[0])
    const sum = rows.reduce((t, r) => t + r[0], 0)
    console.log(`\nTWOPERIOD windows ${u[0]}-${u.at(-1)} and ${v[0]}-${v.at(-1)}: live per_cycle=${((liveOf(v) - liveOf(u)) / per).toFixed(0)}, all sites per_cycle=${(sum / per).toFixed(0)}, ten largest ${(rows.slice(0, 10).reduce((t, r) => t + r[0], 0) / per).toFixed(0)}`)
    for (const [d, k] of rows.slice(0, 10)) {
      console.log(`TOPSITE|per_cycle=${(d / per).toFixed(0)}|bytes ${mean(k, u).toFixed(0)} > ${mean(k, v).toFixed(0)}|${k.slice(0, 420)}`)
      console.log(`TOPSERIES|${span(1, cycles).map((c) => all[c].get(k)?.[0] ?? 0).join(' ')}`)
    }
  }
  console.log(`LIVESERIES|${span(1, cycles).map((c) => series['C.live'][c]).join(' ')}`)
}

if (voided.length) { console.log(`\nVOID: this run measures nothing\n${voided.join('\n')}`); process.exitCode = 1 }
else console.log('\nVALID: every arm ran every event, no error, and delivered what Node delivered')
