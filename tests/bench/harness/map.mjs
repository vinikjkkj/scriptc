// map.mjs <program> <plain-bin> <owners-bin> <out-dir> (LAB): the peak map of one bench program. Three runs: ramap.py (RSS by bucket at the VmHWM
// instant) and heapsite on the shipped binary (arena chunks as they are), heapsite on the owners build (no typed pools, frame pointers) with the cycle
// arena off, so that every object is one malloc with its own stack.
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename } from 'node:path'
const [program, plain, owners, out] = process.argv.slice(2)
const W = process.env.BENCH_WORK, ROOT = process.env.BENCH_DIR, NODE = process.env.BENCH_NODE || 'node', TREE = process.env.TREE
mkdirSync(out, { recursive: true })
const so = `${W}/heapsite.so`
const cc = spawnSync('gcc', ['-O2', '-fPIC', '-shared', '-o', so, `${ROOT}/harness/heapsite.c`, '-lpthread'], { stdio: 'inherit' })
if (cc.status !== 0) process.exit(2)
const store = program.replace('messaging-', '')
let seq = 0
async function run(prefix) { // prefix = the command that ends with the binary; returns after one full scenario
  if (program === 'rest') {
    const req = createRequire(process.env.ZB_APP + '/package.json')
    const mysql = req('mysql2/promise')
    const db = `zapo_map${seq++}`
    const c = await mysql.createConnection({ host: process.env.ZAPO_TEST_MYSQL_HOST ?? '127.0.0.1', port: Number(process.env.ZAPO_TEST_MYSQL_PORT ?? 3306), user: 'root', password: process.env.ZAPO_TEST_MYSQL_PASSWORD ?? '' })
    await c.query(`DROP DATABASE IF EXISTS ${db}`); await c.query(`CREATE DATABASE ${db}`); await c.end()
    const env = { ...process.env, RR_OUT: `${out}/${db}`, RR_APPDIR: `${W}/rest`, RR_DBPORT: process.env.ZAPO_TEST_MYSQL_PORT ?? '3306', ZAPO_FAKE_SERVER: `${TREE}/packages/fake-server`, SMAPS_STDOUT: 'inherit' }
    const r = spawnSync(NODE, ['--import', 'tsx', `${ROOT}/rest/arm.mts`, 'arm', db, ...prefix], { cwd: TREE, env, maxBuffer: 1 << 28, timeout: 1800e3 })
    console.log(`scenario exit=${r.status} ${r.stdout.toString().trim().split('\n').pop()}`)
  } else {
    const r0 = spawnSync(NODE, [`${ROOT}/harness/resetdb.mjs`, store], { stdio: 'inherit' })
    if (r0.status !== 0) process.exit(3)
    const r = spawnSync(prefix[0], prefix.slice(1), { cwd: TREE, env: { ...process.env, ZAPO_BENCH_STORE: store, ZAPO_BENCH_JSON: '1' }, maxBuffer: 1 << 28, timeout: 1800e3 })
    console.log(`scenario exit=${r.status}`)
  }
}
if (process.env.PAGES) { // resident data pages only: the shipped binary (argument 2) and the ordered one (argument 3)
  for (const [label, bin] of [['plain', plain], ['ordered', owners]]) {
    const pj = `${out}/pages-${label}.json`
    await run(['python3', `${ROOT}/harness/ramap.py`, pj, '--', bin])
    const m = JSON.parse(readFileSync(pj, 'utf8'))
    console.log(`\n=== PAGES ${program} ${label}: snapshot ${m.snap_vmrss_kb} kB ${m.data_error ?? ''}`)
    for (const [k, v] of Object.entries(m.classes).sort((a, b) => b[1].Rss - a[1].Rss)) console.log(`class ${k} ${v.Rss} kB`)
    for (const s of m.data_sections ?? []) {
      if (s.resident < 8192) continue
      console.log(`section ${s.name}: resident ${s.resident} of ${s.size} B, ${s.in_symbols} B of it in sized symbols`)
      console.log('  groups: ' + s.groups.map((g) => `${g[0]}=${g[1]}(${g[2]})`).join(' '))
      console.log('  top: ' + s.top.map((t) => `${t[0]}=${t[2]}/${t[1]}`).join(' '))
    }
  }
  process.exit(0)
}
if (process.env.HOLEX) { // who leaves the free bytes and who moves the break (heapsite.c, HS_PIN), then the glibc tunables one at a time
  const so = `${W}/heapsite.so`
  if (spawnSync('gcc', ['-O2', '-fPIC', '-shared', '-o', so, `${ROOT}/harness/heapsite.c`, '-lpthread'], { stdio: 'inherit' }).status !== 0) process.exit(2)
  const extra = program === 'messaging-mysql' ? ['APP_POOL=1'] : []
  const dump = `${out}/hs-pin.txt`
  // HOLEX_OWNERS: the owners build (frame pointers, no typed pools) with the cycle arenas off, so every object is its own block
  const bin = process.env.HOLEX_OWNERS ? owners : plain
  const how = process.env.HOLEX_OWNERS ? ['SCR_CYCLE_ARENA=0'] : ['HS_PIN=1']
  await run(['env', `LD_PRELOAD=${so}`, `HS_ONLY=${basename(bin)}`, `HS_OUT=${dump}`, ...how, ...extra, bin])
  const rep = spawnSync('python3', [`${ROOT}/harness/heapsite.py`, bin, dump], { maxBuffer: 1 << 28 })
  console.log(`=== HOLEX ${program}\n` + rep.stdout.toString() + rep.stderr.toString().slice(-3000))
  const arms = [['default', ''], ['mmap64k', 'glibc.malloc.mmap_threshold=65536'], ['mmap128k', 'glibc.malloc.mmap_threshold=131072'], ['mmap1m', 'glibc.malloc.mmap_threshold=1048576'], ['mxfast0', 'glibc.malloc.mxfast=0'], ['trim128k', 'glibc.malloc.trim_threshold=131072:glibc.malloc.top_pad=0']]
  const got = new Map(arms.map(([a]) => [a, []]))
  for (let r = 0; r < Number(process.env.HOLEX_REPS ?? 7); r++) {
    for (const [arm, tun] of r % 2 ? [...arms].reverse() : arms) {
      const tm = `${out}/tm.txt`
      await run(['python3', `${ROOT}/harness/tmeas.py`, tm, 'env', `GLIBC_TUNABLES=${tun}`, ...extra, plain])
      try { got.get(arm).push(readFileSync(tm, 'utf8').trim().split(' ').map(Number)) } catch { console.log(`TUNE ${program} ${arm} rep ${r}: no record`) }
    }
  }
  const med = (a) => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1] }
  console.log(`TUNE ${program} | arm | reps | peak kB | user+sys ms | sys ms | minor faults | exits`)
  for (const [arm, rows] of got) console.log(`TUNE ${program} | ${arm} | ${rows.length} | ${med(rows.map((x) => x[0]))} | ${med(rows.map((x) => Math.round((x[1] + x[2]) * 1000)))} | ${med(rows.map((x) => Math.round(x[2] * 1000)))} | ${med(rows.map((x) => x[3]))} | ${[...new Set(rows.map((x) => x[4]))].join(',')}`)
  if (!process.env.HOLEX_CENSUS) process.exit(0)
}
if (process.env.HOLES) { // where the free bytes of the main heap are at the resident peak (heaphole.c); messaging-mysql also with the app's pool
  const hh = `${W}/heaphole.so`
  if (spawnSync('gcc', ['-O2', '-fPIC', '-shared', '-o', hh, `${ROOT}/harness/heaphole.c`, '-lpthread'], { stdio: 'inherit' }).status !== 0) process.exit(2)
  const syms = spawnSync('nm', ['-n', plain], { maxBuffer: 1 << 28 }).stdout.toString().split('\n').map((l) => l.split(' ')).filter((p) => p.length === 3).map((p) => [parseInt(p[0], 16), p[2]])
  const tab = syms.find((s) => s[1] === 'scr_cyc_trace_abs')
  console.log(`symbols=${syms.length} trace table=${tab ? tab[0].toString(16) : 'MISSING'} free lists=${syms.some((s) => s[1].startsWith('scr_dyn_free_lists')) ? 'found' : 'MISSING'}`)
  const name = (a) => { let lo = 0, hi = syms.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (syms[m][0] <= a) lo = m; else hi = m - 1 } return syms[lo] ? syms[lo][1] : '?' }
  for (const [label, extra] of program === 'messaging-mysql' ? [['plain-pool', []], ['app-pool', ['APP_POOL=1']]] : [['shipped', []]]) {
    const rec = `${out}/holes-${label}.txt`
    await run(['env', `LD_PRELOAD=${hh}`, `HS_ONLY=${basename(plain)}`, `HA_OUT=${rec}`, `HH_TRACEOFF=${tab ? tab[0].toString(16) : '0'}`, `HH_FREEOFF=${(syms.find((s) => s[1].startsWith('scr_dyn_free_lists')) ?? [0])[0].toString(16)}`, `HH_COUNTOFF=${(syms.find((s) => s[1].startsWith('scr_dyn_free_count')) ?? [0])[0].toString(16)}`, 'HH_PIE=1', ...extra, plain])
    try {
      for (const line of readFileSync(rec, 'utf8').trim().split('\n')) console.log(line.replace(/trace=([0-9a-f]+)/, (_, h) => `trace=${name(parseInt(h, 16))}`).replace(/^HOLE/, `HOLE ${program} [${label}]`))
      try { console.log(`HOLE ${program} [${label}] dyn reuse ${readFileSync(`${rec}.low`, 'utf8').trim()}`) } catch { console.log(`HOLE ${program} [${label}] dyn reuse: no counter`) }
    } catch (e) { console.log(`HOLE ${program} [${label}] no record: ${e}`) }
  }
  process.exit(0)
}
const sj = `${out}/ramap.json`
await run(['python3', `${ROOT}/harness/ramap.py`, sj, '--', plain])
try {
  const m = JSON.parse(readFileSync(sj, 'utf8'))
  console.log(`\n=== MAP ${program}: smaps at the VmHWM instant: snapshot ${m.snap_vmrss_kb} kB, final VmHWM ${m.final_hwm_seen_kb} kB, sum of classes ${m.sum_rss_kb} kB (control: equals the snapshot)`)
  console.log('| class | Rss | Private_Dirty | Private_Clean | Shared_Clean |')
  for (const [k, v] of Object.entries(m.classes).sort((a, b) => b[1].Rss - a[1].Rss)) console.log(`| ${k} | ${v.Rss} | ${v.Private_Dirty} | ${v.Private_Clean} | ${v.Shared_Clean} |`)
  console.log('libs: ' + Object.entries(m.libs).map(([k, v]) => `${k}=${v.Rss}`).join(' '))
  console.log('| top mapping | class | Size | Rss |')
  for (const x of m.mappings.slice(0, 20)) console.log(`| ${basename(x.name)} ${x.perms} | ${x.class} | ${x.Size} | ${x.Rss} |`)
  if (m.text_origin) for (const [k, v] of Object.entries(m.text_origin).slice(0, 10)) console.log(`text origin ${k}: resident ${v.bytes_in_resident_pages} B of ${v.bytes_total} B`)
  if (m.text_top30) console.log('resident functions by size: ' + m.text_top30.map((f) => `${f.name}(${f.size})`).join(' '))
} catch (e) { console.log('ramap failed: ' + e) }
// what glibc holds at the resident peak of the shipped binary, as shipped and with the typed pools' arena off
const hat = `${W}/heapat.so`
if (spawnSync('gcc', ['-O2', '-fPIC', '-shared', '-o', hat, `${ROOT}/harness/heapat.c`, '-lpthread'], { stdio: 'inherit' }).status !== 0) process.exit(2)
for (const [label, extra] of [['shipped', []], ['shipped, SCR_CYCLE_ARENA=0', ['SCR_CYCLE_ARENA=0']]]) {
  for (let rep = 0; rep < 2; rep++) {
    const rec = `${out}/heapat-${extra.length}-${rep}.txt`
    await run(['env', `LD_PRELOAD=${hat}`, `HS_ONLY=${basename(plain)}`, `HA_OUT=${rec}`, ...extra, plain])
    try { for (const line of readFileSync(rec, 'utf8').trim().split('\n')) console.log(`HEAPAT ${program} [${label}] ${line}`) } catch (e) { console.log(`HEAPAT ${program} [${label}] no record: ${e}`) }
  }
}
for (const [label, bin, extra] of [['arena-on (shipped binary)', plain, []], ['arena-off (owners build)', owners, ['SCR_CYCLE_ARENA=0']]]) {
  const dump = `${out}/hs-${extra.length}.txt`
  await run(['env', `LD_PRELOAD=${so}`, `HS_ONLY=${basename(bin)}`, `HS_OUT=${dump}`, ...extra, bin])
  console.log(`\n=== HEAP OWNERS ${program}, ${label}`)
  const r = spawnSync('python3', [`${ROOT}/harness/heapsite.py`, bin, dump], { maxBuffer: 1 << 28 })
  console.log(r.stdout.toString() + r.stderr.toString().slice(-3000))
}
