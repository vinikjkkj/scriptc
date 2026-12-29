// rest-run.mjs --out DIR --reps N arm...     arm = label:path-of-binary     (a Node arm is always added: label node)
// The REST scenario (rest/arm.mts: pairing, history sync, 45 HTTP calls, shutdown) runs against the zapo fake server on Node with the app as a child: the compiled binary, or
// `node zapo-rest-mysql.ts` for the Node arm. The app runs under pmon, so VmHWM of the app pid (pmon's rss_peak_kb) is the REST metric. Each run gets its own MySQL database.
// Parity: http.json, stanzas.json and exit.json of every compiled arm are normalised (ids, timestamps, qr, db names) and compared with the first Node arm.
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync, mkdirSync, existsSync, rmSync } from 'node:fs'
import { nodeCommand, nodeRep, judge } from './noderef.mjs'
import { createRequire } from 'node:module'
const W = process.env.BENCH_WORK, ROOT = process.env.BENCH_DIR, NODE = process.env.BENCH_NODE || 'node', TREE = process.env.TREE
const args = process.argv.slice(2)
let out = 'out', reps = 3, profile = null, smaps = false, ir = false
const arms = []
for (let i = 0; i < args.length; i++) { const a = args[i]; if (a === '--out') out = args[++i]; else if (a === '--reps') reps = Number(args[++i]); else if (a === '--profile') { profile = [args[++i], args[++i]] } else if (a === '--smaps') smaps = true; else if (a === '--ir') ir = true; else arms.push(a) }
mkdirSync(out, { recursive: true })
const req = createRequire(process.env.ZB_APP + '/package.json')
const mysql = req('mysql2/promise')
const APPDIR = `${W}/rest`
const norm = (s) => s.replace(/zapo_[a-z0-9_]+/g, 'DB').replace(/3EB0[0-9A-F]{18}/g, 'RID')
  .replace(/"(uptimeMs|afterMs|ageMs|elapsedMs|ms|latencyMs|createdMs|issuedAt|qrAgeMs|clockSkewMs)":\s*-?\d+/g, '"$1":N').replace(/"qr":\s*"[^"]*"/g, '"qr":"QR"')
  .replace(/"(t|sid|id)":\s*"[^"]*"/g, '"$1":"V"').replace(/"seen":\s*\[[^\]]*\]/g, '"seen":V').replace(/"result":-?\d{1,4}\}/g, '"result":V}')
  .replace(/\b1[0-9]{9,12}\b/g, 'TS').replace(/\d+\.\d+-\d+/g, 'QID').replace(/bytes\(\d+\)/g, 'bytes(N)')
function fingerprint(dir) {
  const parts = []
  for (const f of ['http.json', 'stanzas.json', 'exit.json']) {
    let t = ''; try { t = readFileSync(`${dir}/${f}`, 'utf8') } catch { t = 'MISSING' }
    if (f === 'http.json') { try { t = JSON.stringify(JSON.parse(t).map((r) => ({ s: r.status, h: Object.fromEntries(Object.entries(r.headers || {}).filter(([k]) => k !== 'date')), b: norm(r.body_resp ?? String(r.error)) }))) } catch {} }
    else if (f === 'exit.json') { try { t = JSON.stringify(JSON.parse(t).exited) } catch {} }
    else if (f === 'stanzas.json') { try { const j = JSON.parse(t); t = Array.isArray(j) ? j.map((x) => norm(typeof x === 'string' ? x : JSON.stringify(x))).sort().join('\n') : norm(t) } catch { t = norm(t) } } // sorted multiset: the order of two timing-dependent stanzas is reported by stanza-order, not by the verdict
    else t = norm(t)
    parts.push(f + ':' + t.length + ':' + [...t].reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 7))
  }
  return parts.join('|')
}
if (profile !== null) { // one run of a --layout-profile binary, SIGUSR1 where the HTTP requests begin; profile = [binary, profile-out]
  const db = 'zapo_profile'
  const c = await mysql.createConnection({ host: process.env.ZAPO_TEST_MYSQL_HOST ?? '127.0.0.1', port: Number(process.env.ZAPO_TEST_MYSQL_PORT ?? 3306), user: 'root', password: process.env.ZAPO_TEST_MYSQL_PASSWORD ?? '' })
  await c.query(`DROP DATABASE IF EXISTS ${db}`); await c.query(`CREATE DATABASE ${db}`); await c.end()
  const env = { ...process.env, RR_OUT: out, RR_APPDIR: APPDIR, RR_DBPORT: process.env.ZAPO_TEST_MYSQL_PORT ?? '3306', ZAPO_FAKE_SERVER: `${TREE}/packages/fake-server`, RR_SIGUSR1: '1', SCR_LAYOUT_PROFILE_OUT: profile[1] }
  const r = spawnSync(NODE, ['--import', 'tsx', `${ROOT}/rest/arm.mts`, 'profile', db, profile[0]], { cwd: TREE, env, maxBuffer: 1 << 28, timeout: 900e3 })
  writeFileSync(`${out}/profile-run.stdout.txt`, r.stdout.toString()); writeFileSync(`${out}/profile-run.stderr.txt`, r.stderr.toString().slice(-20000))
  console.log(`rest profile run exit=${r.status} profile=${profile[1]}`)
  process.exit(r.status === 0 ? 0 : 1)
}
const all = [`node:NODE`, ...arms]
const results = { reps, node: spawnSync(NODE, ['--version']).stdout.toString().trim(), runs: [] }
const good = (r) => r.exit === 0 && r.complete
for (let rep = 0; rep < reps; rep++) {
  const order = all.map((_, i) => all[(i + rep) % all.length])
  for (const a of order) {
    const label = a.split(':')[0], bin = a.slice(a.indexOf(':') + 1)
    const db = `zapo_${label.replace(/[^a-z0-9]/gi, '')}${rep}`
    const c = await mysql.createConnection({ host: process.env.ZAPO_TEST_MYSQL_HOST ?? '127.0.0.1', port: Number(process.env.ZAPO_TEST_MYSQL_PORT ?? 3306), user: 'root', password: process.env.ZAPO_TEST_MYSQL_PASSWORD ?? '' })
    await c.query(`DROP DATABASE IF EXISTS ${db}`); await c.query(`CREATE DATABASE ${db}`); await c.end()
    const run = `${out}/${label}.${rep}`; mkdirSync(run, { recursive: true })
    const attempt = async () => {
    const pj = `${run}/pmon.json`
    const cmd = label === 'node' ? [NODE, `${APPDIR}/zapo-rest-mysql.ts`] : [bin]
    const env = { ...process.env, ...labEnv(label), RR_OUT: run, RR_APPDIR: APPDIR, RR_DBPORT: process.env.ZAPO_TEST_MYSQL_PORT ?? '3306', ZAPO_FAKE_SERVER: `${TREE}/packages/fake-server` }
    for (const f of [pj, `${run}/arm/http.json`, `${run}/arm/stanzas.json`, `${run}/arm/exit.json`]) rmSync(f, { force: true })
    const r = spawnSync(NODE, ['--import', 'tsx', `${ROOT}/rest/arm.mts`, 'arm', db, `${W}/pmon`, '-o', pj, '--', ...(label === 'node' ? nodeCommand(cmd) : cmd)], { cwd: TREE, env, maxBuffer: 1 << 28, timeout: 900e3 })
    writeFileSync(`${run}/arm.stdout.txt`, r.stdout.toString()); writeFileSync(`${run}/arm.stderr.txt`, r.stderr.toString().slice(-20000))
    let pm = null; try { pm = JSON.parse(readFileSync(pj, 'utf8')) } catch {}
    const fp = fingerprint(`${run}/arm`)
    const complete = r.status === 0 && ['http.json', 'stanzas.json', 'exit.json'].every((f) => existsSync(`${run}/arm/${f}`))
    const rec = ({ label, rep, exit: pm ? pm.exit : r.status, vmhwm_kb: pm?.rss_peak_kb ?? null, cpu_ms: pm?.cpu_self_ms ?? null, cpu_ru_ms: pm?.cpu_ru_ms ?? null, cpu_ru_utime_us: pm?.cpu_ru_utime_us ?? null, cpu_ru_stime_us: pm?.cpu_ru_stime_us ?? null, fp, complete })
    results.runs.push(rec)
    console.error(`rep ${rep} ${label}: exit=${pm ? pm.exit : r.status} vmhwm_kb=${pm?.rss_peak_kb}`)
    return rec
    }
    if (label === 'node') await nodeRep(attempt, good, results)
    else await attempt()
  }
}
// --smaps: one extra run per arm (the Node arm too) under smapspeak.py, which polls VmRSS every 10 ms and keeps the /proc/<pid>/smaps snapshot at the highest VmRSS, bucketed (code, rodata, data,
// heap(brk), anon-mmap, stack ...), plus an Rss timeline; arm.mts writes times.json (login, key share sent, first GET, spawn: ms since the arm started) to place the peak in the scenario.
results.smaps = {}
const smapsAll = {}
// LAB: the environment of each arm (every arm carries the same variables, so the environment has one size)
const labEnv = (label) => ({ SCR_LAB_KEEP: label === 'cand0' ? '0' : '2', SCR_TEXT_DROP_FAULTS: { cand192: '192', cand128: '128' }[label] ?? '256', SCR_LAB_DROPS: '1' })
const SMAPS_REPS = Number(process.env.SMAPS_REPS ?? 1)
if (smaps) for (let rep = 0; rep < SMAPS_REPS; rep++) for (const a of all.map((_, i) => all[(i + rep) % all.length])) {
  const label = a.split(':')[0], bin = a.slice(a.indexOf(':') + 1)
  if (label === 'node' && rep > 0) continue
  const db = `zapo_${label.replace(/[^a-z0-9]/gi, '')}sm`
  const c = await mysql.createConnection({ host: process.env.ZAPO_TEST_MYSQL_HOST ?? '127.0.0.1', port: Number(process.env.ZAPO_TEST_MYSQL_PORT ?? 3306), user: 'root', password: process.env.ZAPO_TEST_MYSQL_PASSWORD ?? '' })
  await c.query(`DROP DATABASE IF EXISTS ${db}`); await c.query(`CREATE DATABASE ${db}`); await c.end()
  const run = `${out}/${label}.smaps${rep}`; mkdirSync(run, { recursive: true })
  const sj = `${run}/smaps.json`
  const cmd = label === 'node' ? [NODE, `${APPDIR}/zapo-rest-mysql.ts`] : [bin]
  const env = { ...process.env, RR_OUT: run, RR_APPDIR: APPDIR, RR_DBPORT: process.env.ZAPO_TEST_MYSQL_PORT ?? '3306', ZAPO_FAKE_SERVER: `${TREE}/packages/fake-server`, SMAPS_STDOUT: 'inherit', ...labEnv(label) }
  const r = spawnSync(NODE, ['--import', 'tsx', `${ROOT}/rest/arm.mts`, 'arm', db, 'python3', `${ROOT}/harness/smapspeak.py`, sj, '--', ...cmd], { cwd: TREE, env, maxBuffer: 1 << 28, timeout: 900e3 })
  writeFileSync(`${run}/arm.stdout.txt`, r.stdout.toString()); writeFileSync(`${run}/arm.stderr.txt`, r.stderr.toString().slice(-20000))
  let sm = null, tm = null; try { sm = JSON.parse(readFileSync(sj, 'utf8')) } catch {}
  try { tm = JSON.parse(readFileSync(`${run}/arm/times.json`, 'utf8')) } catch {}
  if (sm) {
    // drops, and those from 10 s of the arm on (the HTTP burst starts at about 11 s)
    const lines = spawnSync('grep', ['-hoE', 'LABDROP [a-z]+ [0-9.]+', `${run}/arm/app.log`]).stdout.toString().split('\n').filter(Boolean).map((l) => l.split(' '))
    const late = lines.filter((l) => Number(l[2]) >= sm.t0_monotonic + 10)
    Object.assign(sm, { drops: lines.length, burst_drops: late.length, burst_text_drops: late.filter((l) => l[1] === 'text').length, code_kb: sm.classes?.['main-binary:code(r-x)']?.Rss ?? 0 })
    ;(smapsAll[label] ??= [])[rep] = { ...sm, times: tm }
    console.error(`LABREP ${rep} ${label} peak=${sm.peak_vmrss_kb} hwm=${sm.vmhwm_kb} code=${sm.code_kb} drops=${sm.drops} burst_drops=${sm.burst_drops} cpu_ms=${sm.cpu_ms} burst_cpu_ms=${sm.burst_cpu_ms}`)
  }
  console.error(`SMAPSREP ${rep} ${label} peak=${sm?.peak_vmrss_kb} ${JSON.stringify(Object.fromEntries(Object.entries(sm?.classes ?? {}).map(([k, v]) => [k, v.Rss])))}`)
}
for (const [label, xs] of Object.entries(smapsAll)) { const s = xs.filter(Boolean).sort((a, b) => a.peak_vmrss_kb - b.peak_vmrss_kb); results.smaps[label] = s[Math.floor(s.length / 2)] ?? null }
// --ir: one run per compiled arm under callgrind (the whole scenario, RR_SLOW stretches the driver's waits); <label>.callgrind.out lands in the result dir for report.mjs / reach.mjs
results.ir = {}
if (ir) for (const a of arms) {
  const label = a.split(':')[0], bin = a.slice(a.indexOf(':') + 1)
  const db = `zapo_${label.replace(/[^a-z0-9]/gi, '')}cg`
  const c = await mysql.createConnection({ host: process.env.ZAPO_TEST_MYSQL_HOST ?? '127.0.0.1', port: Number(process.env.ZAPO_TEST_MYSQL_PORT ?? 3306), user: 'root', password: process.env.ZAPO_TEST_MYSQL_PASSWORD ?? '' })
  await c.query(`DROP DATABASE IF EXISTS ${db}`); await c.query(`CREATE DATABASE ${db}`); await c.end()
  const run = `${out}/${label}.cg`; mkdirSync(run, { recursive: true })
  const cg = `${out}/${label}.callgrind.out`
  const env = { ...process.env, RR_OUT: run, RR_APPDIR: APPDIR, RR_DBPORT: process.env.ZAPO_TEST_MYSQL_PORT ?? '3306', ZAPO_FAKE_SERVER: `${TREE}/packages/fake-server`, RR_SLOW: process.env.RR_SLOW ?? '60' }
  const r = spawnSync(NODE, ['--import', 'tsx', `${ROOT}/rest/arm.mts`, 'arm', db, 'valgrind', '--tool=callgrind', `--callgrind-out-file=${cg}`, bin], { cwd: TREE, env, maxBuffer: 1 << 28, timeout: 4 * 3600e3 })
  writeFileSync(`${run}/arm.stdout.txt`, r.stdout.toString()); writeFileSync(`${run}/arm.stderr.txt`, r.stderr.toString().slice(-20000))
  let ok = null; try { const t = readFileSync(cg, 'utf8'); const m = /^totals:\s*(\d+)/m.exec(t) ?? /^summary:\s*(\d+)/m.exec(t); ok = m ? Number(m[1]) : null } catch {}
  results.ir[label] = ok
  console.error(`callgrind ${label}: exit=${r.status} Ir=${ok}; http requests ${(() => { try { return JSON.parse(readFileSync(`${run}/arm/http.json`, 'utf8')).length } catch { return '?' } })()}`)
}
const nodeRun = judge(results.runs, 'fp', good)
// LAB: paired tables (rep by rep) of the VmHWM runs and of the smaps runs, and which runs reused a kept reservation
{
  const M = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 : NaN }
  const labs = arms.map((a) => a.split(':')[0])
  const hwm = (l, r) => results.runs.find((x) => x.label === l && x.rep === r)?.vmhwm_kb
  const pairs = (f, l, b, n) => { const d = []; for (let r = 0; r < n; r++) { const x = f(l, r), y = f(b, r); if (x != null && y != null) d.push(x - y) } return d }
  for (const [l, b] of [['cand', 'base'], ['cand0', 'base'], ['base2', 'base'], ['cand', 'cand0'], ['cand', 'base2'], ['cand0', 'base2']]) {
    const d = pairs(hwm, l, b, reps)
    console.log(`PAIR vmhwm ${l}-${b} n=${d.length} median=${M(d)} mean=${(d.reduce((a, c) => a + c, 0) / d.length).toFixed(0)} up=${d.filter((x) => x > 0).length} all=${d.join(',')}`)
  }
  for (const l of labs) console.log(`ARRKEEP ${l} runs_that_reused=${results.runs.filter((x) => x.label === l && spawnSync('grep', ['-rq', 'ARRKEEP first reuse', `${out}/${l}.${x.rep}`]).status === 0).length}/${reps}`)
  const labs2 = Object.keys(smapsAll).filter((l) => l !== 'node')
  for (const key of ['peak_vmrss_kb', 'vmhwm_kb', 'code_kb', 'drops', 'burst_drops', 'cpu_ms', 'burst_cpu_ms']) {
    const v = (l, r) => smapsAll[l]?.[r]?.[key] ?? null
    for (const l of labs2) {
      const vals = smapsAll[l].filter(Boolean).map((s) => s[key])
      const d = pairs(v, l, 'base', SMAPS_REPS), q = []
      for (let r = 0; r < SMAPS_REPS; r++) { const x = v(l, r), y = v('base', r); if (x != null && y) q.push(x / y) }
      console.log(`LAB ${key} ${l} median=${M(vals)} vs base: paired_median=${M(d)} ratio=${M(q).toFixed(4)} up=${d.filter((x) => x > 0).length}/${d.length}`)
    }
  }
  const names = [...new Set(Object.values(smapsAll).flat().flatMap((s) => Object.keys(s?.classes ?? {})))]
  const cls = (k) => (l, r) => { const s = smapsAll[l]?.[r]; return s ? (k === 'PEAK' ? s.peak_vmrss_kb : s.classes[k]?.Rss ?? 0) : null }
  for (const k of ['PEAK', ...names]) {
    console.log(`SPLIT ${k} median kB: ${Object.keys(smapsAll).map((l) => `${l}=${M(smapsAll[l].filter(Boolean).map((s) => k === 'PEAK' ? s.peak_vmrss_kb : s.classes[k]?.Rss ?? 0))}`).join(' ')} | paired: ${[['cand', 'base'], ['cand0', 'base'], ['base2', 'base']].map(([l, b]) => `${l}-${b}=${M(pairs(cls(k), l, b, SMAPS_REPS))}`).join(' ')}`)
  }
}
// PARITYDIFF: for every compiled run that DIFFERS, print what differs against the first node run (same normalisation as fingerprint), per file: the first 12 differing
// positions, whether the two sides hold the SAME multiset of records (ordering-only) or not (content), and the records only one side has. Log only; no verdict changes.
const recsOf = (dir, f) => {
  let t = ''; try { t = readFileSync(`${dir}/${f}`, 'utf8') } catch { return ['MISSING'] }
  try {
    if (f === 'http.json') return JSON.parse(t).map((r) => JSON.stringify({ s: r.status, h: Object.fromEntries(Object.entries(r.headers || {}).filter(([k]) => k !== 'date')), b: norm(r.body_resp ?? String(r.error)) }))
    if (f === 'exit.json') return [JSON.stringify(JSON.parse(t).exited)]
    const j = JSON.parse(t); if (Array.isArray(j)) return j.map((x) => norm(typeof x === 'string' ? x : JSON.stringify(x)))
  } catch {}
  return norm(t).split('\n')
}
// stanza-order: the verdict above compares stanzas.json as a sorted multiset; this line keeps a reorder visible per compiled run (positions that differ vs the first node run).
if (nodeRun) for (const r of results.runs) {
  if (r.label === 'node') continue
  const A = recsOf(`${out}/node.${nodeRun.rep}/arm`, 'stanzas.json'), B = recsOf(`${out}/${r.label}.${r.rep}/arm`, 'stanzas.json')
  const sa = [...A].sort(), sb = [...B].sort()
  const same = sa.length === sb.length && sa.every((x, i) => x === sb[i])
  const pos = []; for (let i = 0; i < Math.max(A.length, B.length); i++) if (A[i] !== B[i]) pos.push(i)
  console.error(`stanza-order: ${r.label} rep ${r.rep}: ${!same ? `CONTENT-DIFFERS(${A.length} vs ${B.length} records)` : pos.length === 0 ? 'SAME' : `REORDERED(${pos.join(',')})`}`)
}
if (nodeRun) for (const r of results.runs) {
  if (r.label === 'node' || r.parity !== 'DIFFERS') continue
  for (const f of ['http.json', 'stanzas.json', 'exit.json']) {
    const A = recsOf(`${out}/node.${nodeRun.rep}/arm`, f), B = recsOf(`${out}/${r.label}.${r.rep}/arm`, f)
    const eq = A.length === B.length && A.every((x, i) => x === B[i])
    if (eq) { console.error(`PARITYDIFF ${r.label} rep ${r.rep} ${f}: identical (${A.length} records)`); continue }
    const sa = [...A].sort(), sb = [...B].sort()
    const same = sa.length === sb.length && sa.every((x, i) => x === sb[i])
    console.error(`PARITYDIFF ${r.label} rep ${r.rep} ${f}: node ${A.length} records, compiled ${B.length}; multiset ${same ? 'EQUAL (ordering only)' : 'DIFFERENT (content)'}`)
    let shown = 0
    for (let i = 0; i < Math.max(A.length, B.length) && shown < 12; i++) if (A[i] !== B[i]) { shown++; { const a = String(A[i]), b = String(B[i]); let k = 0; while (k < a.length && a[k] === b[k]) k++; const w = (s) => s.slice(Math.max(0, k - 80), k + 160); console.error(`  [${i}] first difference at char ${k}\n  [${i}] node: ...${w(a)}\n  [${i}] comp: ...${w(b)}`) } }
    if (!same) {
      const cnt = (xs) => { const m = new Map(); for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1); return m }
      const ma = cnt(A), mb = cnt(B); let k = 0
      for (const [x, n] of ma) { const o = mb.get(x) ?? 0; if (n > o && k++ < 8) console.error(`  only-node (x${n - o}): ${x.slice(0, 300)}`) }
      for (const [x, n] of mb) { const o = ma.get(x) ?? 0; if (n > o && k++ < 16) console.error(`  only-comp (x${n - o}): ${x.slice(0, 300)}`) }
    }
  }
}
writeFileSync(`${out}/results.json`, JSON.stringify(results, null, 1))
const med = (xs) => { const s = xs.filter((x) => x != null).sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null }
const pct = (a, b) => (a == null || b == null || a === 0 ? '' : `${b >= a ? '+' : ''}${(((b - a) / a) * 100).toFixed(2)}%`)
const labels = ['node', ...arms.map((a) => a.split(':')[0])]
const rows = ['| arm | VmHWM kB per rep | median | vs base | parity |', '|---|---|---|---|---|']
for (const l of labels) {
  const rs = results.runs.filter((r) => r.label === l)
  const baseL = l.endsWith('-ordered') ? l.slice(0, -8) : l.startsWith('cand') ? 'base' + l.slice(4) : null
  rows.push(`| ${l} | ${rs.map((r) => r.vmhwm_kb).join(' / ')} | ${med(rs.map((r) => r.vmhwm_kb))} | ${baseL && labels.includes(baseL) ? pct(med(results.runs.filter((r) => r.label === baseL).map((r) => r.vmhwm_kb)), med(rs.map((r) => r.vmhwm_kb))) : ''} | ${[...new Set(rs.map((r) => r.parity))].join('/')} |`)
}
const smapsLines = []
for (const l of labels) { const sm = results.smaps[l]; if (!sm) continue
  smapsLines.push(`\nsmaps at the VmRSS peak, ${l}: peak ${sm.peak_vmrss_kb} kB, VmHWM at exit ${sm.vmhwm_kb ?? '?'} kB, scenario times ${JSON.stringify(sm.times)}`)
  smapsLines.push('| class | Rss kB | Pss kB | Private_Dirty kB | Anonymous kB |', '|---|---|---|---|---|')
  for (const [k, v] of Object.entries(sm.classes ?? sm.by_class ?? {}).sort((a, b) => (b[1].Rss ?? 0) - (a[1].Rss ?? 0))) smapsLines.push(`| ${k} | ${v.Rss} | ${v.Pss} | ${v.Private_Dirty} | ${v.Anonymous} |`)
  smapsLines.push(`timeline (s, VmRSS kB): ${JSON.stringify(sm.timeline)}`)
}
writeFileSync(`${out}/summary.md`, `REST (zapo-rest-mysql), reps: ${reps}, node ${results.node}\n\n` + rows.join('\n') + '\n' + smapsLines.join('\n') + '\n')
writeFileSync(`${out}/summary.txt`, labels.map((l) => { const rs = results.runs.filter((r) => r.label === l); return `rest ${l} reps=${rs.length} exit=${rs.map((r) => r.exit).join(',')} vmhwm_kb=${rs.map((r) => r.vmhwm_kb).join(',')} median=${med(rs.map((r) => r.vmhwm_kb))} parity=${[...new Set(rs.map((r) => r.parity))].join('/')}` }).join('\n') + '\n')
console.log(readFileSync(`${out}/summary.txt`, 'utf8'))
