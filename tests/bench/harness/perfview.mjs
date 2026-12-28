// lab/wsfinal-perfview: perfview.mjs STORE label:binary label:binary - records send_group only (every scenario runs), both arms interleaved on one runner.
// PV_REPS perf records and PV_REPS perf stat runs per arm at PV_MSGS messages; self time per leaf, per nearest compiled caller and per pair,
// in us of CPU per message, first arm against second, so that each table adds up to the total difference.
import { spawn, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
const NODE = process.env.BENCH_NODE || 'node', TREE = process.env.TREE, W = process.env.BENCH_WORK
const HZ = 999, MSGS = Number(process.env.PV_MSGS || 4000), REPS = Number(process.env.PV_REPS || 5), PHASE = 'send_group'
const [store, ...rest] = process.argv.slice(2)
const arms = rest.filter((a) => a !== 'node').map((a) => ({ label: a.slice(0, a.indexOf(':')), bin: a.slice(a.indexOf(':') + 1) }))
const TICK = Number(spawnSync('getconf', ['CLK_TCK'], { encoding: 'utf8' }).stdout) || 100
const cpu = (pid) => { const s = readFileSync(`/proc/${pid}/stat`, 'utf8'); const f = s.slice(s.lastIndexOf(')') + 2).split(' '); return (Number(f[11]) + Number(f[12])) / TICK }
const norm = (s) => (s.startsWith('sc_') && !/_m\d+_/.test(s) ? s.replace(/\d+/g, 'N') : s.replace(/dynproj_\d+/g, 'dynproj_N'))
const add = (m, k, v = 1) => m.set(k, (m.get(k) || 0) + v)
function run(bin, tool) {
  return new Promise((end) => {
    const p = spawn(bin, [], { cwd: TREE, env: { ...process.env, ZAPO_BENCH_STORE: store, ZAPO_BENCH_JSON: '1', ZAPO_BENCH_MESSAGES: String(MSGS) }, stdio: ['ignore', 'pipe', 'ignore'] })
    let buf = '', t = null, done = null, c0 = 0, c = NaN, err = ''
    p.stdout.on('data', (d) => {
      buf += d
      const l = buf.split('\n'); buf = l.pop()
      for (const x of l) {
        if (x === `[phase-begin] ${PHASE}`) {
          c0 = cpu(p.pid)
          const [cmd, args] = tool(p.pid)
          t = spawn(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'] })
          t.stderr.on('data', (e) => { err += e })
          done = new Promise((r) => t.on('close', r))
        } else if (x === `[phase-end] ${PHASE}` && t) { c = cpu(p.pid) - c0; t.kill('SIGINT') }
      }
    })
    p.on('close', async (code) => { if (done) await done; end({ code, cpu: c, err }) })
  })
}
const got = Object.fromEntries(arms.map((a) => [a.label, { leaf: new Map(), owner: new Map(), pair: new Map(), dso: new Map(), n: 0, stat: new Map(), cpu: [] }]))
for (let r = 0; r < REPS; r += 1) for (const a of r % 2 ? [...arms].reverse() : arms) {
  const g = got[a.label]
  const s = await run(a.bin, (pid) => ['perf', ['stat', '-x', ';', '-e', 'task-clock,cycles,instructions,branch-misses,cache-references,cache-misses,L1-dcache-loads,L1-dcache-load-misses,LLC-load-misses,page-faults,context-switches', '-p', String(pid)]])
  g.cpu.push(s.cpu)
  const vals = []
  for (const line of s.err.split('\n')) { const f = line.split(';'); if (f.length > 2 && f[2]) { if (/^\d/.test(f[0])) add(g.stat, f[2], Number(f[0]) / REPS); vals.push(`${f[2]}=${f[0]}`) } }
  console.log(`PVSTAT ${a.label} rep=${r} exit=${s.code} cpu_s=${s.cpu.toFixed(2)} ${vals.join(' ')}`)
  const data = `${W}/pv-${a.label}.data`
  const p = await run(a.bin, (pid) => ['perf', ['record', '-F', String(HZ), '--call-graph=dwarf,16384', '-p', String(pid), '-o', data]])
  const text = spawnSync('perf', ['script', '-i', data, '-F', 'comm,ip,sym,dso', '--no-inline'], { encoding: 'utf8', maxBuffer: 1 << 30 }).stdout
  let n = 0
  for (const block of text.split('\n\n')) {
    const frames = []
    for (const x of block.split('\n')) { const m = /(?:^|\s)[0-9a-f]{4,16} (.*) \((.*)\)$/.exec(x); if (m) frames.push({ sym: norm(m[1]), dso: m[2] }) }
    if (!frames.length) continue
    n += 1
    let leaf = /kallsyms|vmlinux|\[kernel/.test(frames[0].dso) ? '(kernel)' : frames[0].sym
    // an unnamed leaf is told by its object and by the first named function above it
    if (leaf === '[unknown]') leaf = `[unknown ${frames[0].dso.split('/').pop()}] < ${frames.find((f) => f.sym !== '[unknown]')?.sym ?? '?'}`
    const owner = frames.find((f) => f.sym.startsWith('sc_'))?.sym ?? '(no compiled frame)'
    add(g.leaf, leaf); add(g.owner, owner); add(g.pair, `${owner} > ${leaf}`)
  }
  g.n += n
  console.log(`PVREC ${a.label} rep=${r} exit=${p.code} samples=${n}`)
}
const [A, B] = arms.map((a) => got[a.label])
const us = (c) => (c / HZ / REPS / MSGS) * 1e6
for (const a of arms) console.log(`PVTOTAL ${a.label} sampled_us_per_msg=${us(got[a.label].n).toFixed(1)} procstat_cpu_s=${got[a.label].cpu.map((x) => x.toFixed(2)).join('/')} ${[...got[a.label].stat].map(([k, v]) => `${k}=${v.toFixed(0)}`).join(' ')}`)
for (const [title, key, top, bottom] of [['LEAF', 'leaf', 45, 20], ['OWNER', 'owner', 40, 20], ['PAIR', 'pair', 50, 20]]) {
  const rows = [...new Set([...A[key].keys(), ...B[key].keys()])].map((k) => [k, us(A[key].get(k) || 0), us(B[key].get(k) || 0)]).sort((x, y) => (y[2] - y[1]) - (x[2] - x[1]))
  const sum = (v) => v.reduce((t, r) => t + r[2] - r[1], 0)
  console.log(`PV${title} total_diff=${sum(rows).toFixed(1)} rose=${sum(rows.filter((r) => r[2] > r[1])).toFixed(1)} fell=${sum(rows.filter((r) => r[2] < r[1])).toFixed(1)} shown_top=${sum(rows.slice(0, top)).toFixed(1)} shown_bottom=${sum(rows.slice(-bottom)).toFixed(1)}`)
  for (const [k, x, y] of [...rows.slice(0, top), ...rows.slice(-bottom)]) console.log(`PV${title} ${(y - x >= 0 ? '+' : '') + (y - x).toFixed(1)} base=${x.toFixed(1)} cand=${y.toFixed(1)} ${k.slice(0, 200)}`)
}
