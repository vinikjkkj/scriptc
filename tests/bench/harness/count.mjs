// count.mjs <program> <instrumented-bin> <out-dir> <control-bin> (LAB): one run of the program under tdcount.so, then the table per converter site.
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename } from 'node:path'
const [program, bin, out, control] = process.argv.slice(2)
const W = process.env.BENCH_WORK, ROOT = process.env.BENCH_DIR, NODE = process.env.BENCH_NODE || 'node', TREE = process.env.TREE
mkdirSync(out, { recursive: true })
const so = `${W}/tdcount.so`
if (spawnSync('gcc', ['-O2', '-fPIC', '-shared', '-o', so, `${ROOT}/harness/tdcount.c`, '-ldl', '-lpthread'], { stdio: 'inherit' }).status !== 0) process.exit(2)
const wrap = (b, rep, extra = []) => {
  writeFileSync(`${rep}.syms`, spawnSync('nm', ['-n', '--defined-only', b], { maxBuffer: 1 << 28 }).stdout)
  return ['env', `LD_PRELOAD=${so}`, `TD_SYMS=${rep}.syms`, `TD_OUT=${rep}`, `TD_MATCH=${basename(b)}`, 'SCR_CYCLE_ARENA=0', 'SCR_STRING_ARENA=0', ...extra, b]
}
function table(rep, top, label) {
  let t
  try { t = readFileSync(rep, 'utf8').split('\n') } catch { console.log(`${label}: no report`); return }
  console.log(`\n=== ${label} ${t[0]}`)
  const sites = new Map()
  for (const l of t) {
    const m = /^SITE (\d+) td=(\S+) caller=(\S+) trees=(\d+) bytes=(\d+) peaklive=(-?\d+) sampled=(\d+)/.exec(l)
    if (m) sites.set(m[1], { td: m[2], caller: m[3], trees: +m[4], bytes: +m[5], peak: +m[6], sampled: +m[7], cls: {}, readers: {} })
    const s = /^T (\d+) n=(\d+)(.*)$/.exec(l)
    if (s) {
      const site = sites.get(s[1]), acc = s[3].trim() ? s[3].trim().split(' ') : [], hits = +s[2]
      const has = (re) => acc.some((a) => re.test(a))
      const cls = acc.length === 0 ? 'never'
        : has(/^scr_dyn_(obj_put|obj_set|key_set|any_set|obj_delete|key_delete|delete|arr_set|arr_push)/) ? 'written'
        : has(/json|stringify|scr_jb_put|inspect|insp_|obj_keys|objwalk|entries|assign|spread|iter|clone|key_order|own_keys|deep_equal/) ? 'enumerated'
        : acc.every((a) => /<sc_(dc|da)_|^sc_(dc|da)_/.test(a)) ? 'static-consumer'
        : hits <= 3 ? 'read-1-3' : hits <= 40 ? 'read-4-40' : 'read-often'
      site.cls[cls] = (site.cls[cls] || 0) + 1
      for (const a of acc) site.readers[a] = (site.readers[a] || 0) + 1
    }
  }
  const all = [...sites.values()].sort((a, b) => b.bytes - a.bytes)
  const sum = (k) => all.reduce((n, s) => n + s[k], 0)
  console.log(`sites=${all.length} trees=${sum('trees')} bytes=${sum('bytes')} live_at_peak=${sum('peak')}`)
  const total = {}
  for (const s of all) for (const [c, n] of Object.entries(s.cls)) { const share = n / s.sampled; total[c] = total[c] || [0, 0, 0]; total[c][0] += share * s.trees; total[c][1] += share * s.bytes; total[c][2] += share * s.peak }
  console.log('TOTAL by class (trees, bytes, live at peak; weighted from the samples):', Object.entries(total).map(([c, v]) => `${c}=${v.map((x) => Math.round(x)).join('/')}`).join(' '))
  for (const s of all.slice(0, top)) {
    const readers = Object.entries(s.readers).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k, n]) => `${k}:${n}`).join(' ')
    console.log(`SITE ${s.td} from ${s.caller} trees=${s.trees} B/tree=${Math.round(s.bytes / s.trees)} bytes=${s.bytes} peak=${s.peak} sampled=${s.sampled} ${JSON.stringify(s.cls)} | ${readers}`)
  }
}
// the blind control first: four record types, one consumer each
if (control) {
  const rep = `${out}/control.rep`
  const w = wrap(control, rep, ['TD_EVERY=1'])
  const r = spawnSync(w[0], w.slice(1), { stdio: 'inherit' })
  console.log(`control exit=${r.status}`)
  table(rep, 10, 'CONTROL (expected: R1 enumerated, R2 read by key, R3 never, R4 read by a static consumer)')
}
const rep = `${out}/${program}.rep`
if (program === 'rest') {
  const req = createRequire(process.env.ZB_APP + '/package.json')
  const mysql = req('mysql2/promise')
  const db = 'zapo_count'
  const c = await mysql.createConnection({ host: process.env.ZAPO_TEST_MYSQL_HOST ?? '127.0.0.1', port: Number(process.env.ZAPO_TEST_MYSQL_PORT ?? 3306), user: 'root', password: process.env.ZAPO_TEST_MYSQL_PASSWORD ?? '' })
  await c.query(`DROP DATABASE IF EXISTS ${db}`); await c.query(`CREATE DATABASE ${db}`); await c.end()
  const env = { ...process.env, RR_OUT: `${out}/${db}`, RR_APPDIR: `${W}/rest`, RR_DBPORT: process.env.ZAPO_TEST_MYSQL_PORT ?? '3306', ZAPO_FAKE_SERVER: `${TREE}/packages/fake-server` }
  const r = spawnSync(NODE, ['--import', 'tsx', `${ROOT}/rest/arm.mts`, 'arm', db, ...wrap(bin, rep)], { cwd: TREE, env, maxBuffer: 1 << 28, timeout: 3600e3 })
  console.log(`scenario exit=${r.status} ${r.stdout.toString().trim().split('\n').pop()}`)
} else {
  const store = program.replace('messaging-', '')
  if (spawnSync(NODE, [`${ROOT}/harness/resetdb.mjs`, store], { stdio: 'inherit' }).status !== 0) process.exit(3)
  const w = wrap(bin, rep)
  const r = spawnSync(w[0], w.slice(1), { cwd: TREE, env: { ...process.env, ZAPO_BENCH_STORE: store, ZAPO_BENCH_JSON: '1', ZAPO_BENCH_PREKEY_TIMEOUT_MS: '1800000' }, maxBuffer: 1 << 28, timeout: 3600e3 })
  console.log(`scenario exit=${r.status} signal=${r.signal}`)
  console.log(r.stdout.toString().trim().split('\n').slice(-6).join('\n'))
  console.log(r.stderr.toString().trim().split('\n').slice(-12).join('\n'))
}
table(rep, 25, program)
