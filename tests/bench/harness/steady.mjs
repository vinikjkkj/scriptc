// lab/cpucore: steady.mjs SIZES REPS STORE label:binary... (SIZES = "2000,4000"). Where the marginal CPU of a message goes, ours and Node, on one
// runner. Lanes: node (--cpu-prof, main thread stacks), nodeplain and cand-plain (no profiler: the control of the instrument), each arm under
// perf with dwarf stacks. Every lane records CPU per thread from /proc at the phase marks. Stacks are folded per phase into result/steady.json.gz.
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
const NODE = process.env.BENCH_NODE || 'node', TREE = process.env.TREE, W = process.env.BENCH_WORK
const HZ = 997, PHASES = ['send_1to1', 'send_group']
const [sizesArg, repsArg, store, ...arms] = process.argv.slice(2)
const sizes = sizesArg.split(',').map(Number), reps = Number(repsArg)
const TCK = Number(spawnSync('getconf', ['CLK_TCK'], { encoding: 'utf8' }).stdout) || 100
const bench = `packages/fake-server/bench-messaging-${store}/messaging.bench.ts`
mkdirSync(`${W}/result`, { recursive: true })
writeFileSync(`${W}/marks.cjs`, "const w = process.stdout.write.bind(process.stdout)\nprocess.stdout.write = (c, ...r) => { if (typeof c === 'string' && c.startsWith('[phase-')) w(`MARK ${process.hrtime.bigint() / 1000n} ${c}`); return w(c, ...r) }\n")
const now = () => Number(process.hrtime.bigint()) / 1000
function threads(pid) {
  const out = {}
  try {
    for (const t of readdirSync(`/proc/${pid}/task`)) {
      try {
        const s = readFileSync(`/proc/${pid}/task/${t}/stat`, 'utf8')
        const name = s.slice(s.indexOf('(') + 1, s.lastIndexOf(')'))
        const f = s.slice(s.lastIndexOf(')') + 2).split(' ')
        out[t] = [t === String(pid) ? 'main' : name, Number(f[11]) / TCK, Number(f[12]) / TCK]
      } catch {}
    }
  } catch {}
  return out
}
function diff(a, b) {
  const out = {}
  for (const [t, [name, u, s]] of Object.entries(b)) {
    const x = a[t] ?? [name, 0, 0]
    const o = (out[name] ??= [0, 0])
    o[0] += u - x[1]; o[1] += s - x[2]
  }
  return out
}
function lane(cmd, n, perfData) {
  // every run starts from an empty database, as run.mjs does: postgres has no zapo_test until someone makes it
  if (store !== 'memory' && spawnSync(NODE, [`${process.env.BENCH_DIR}/harness/resetdb.mjs`, store], { stdio: 'inherit' }).status !== 0) process.exit(3)
  return new Promise((end) => {
    const p = spawn(cmd[0], cmd.slice(1), { cwd: TREE, env: { ...process.env, ZAPO_BENCH_STORE: store, ZAPO_BENCH_JSON: '1', ZAPO_BENCH_MESSAGES: String(n) }, stdio: ['ignore', 'pipe', 'pipe'] })
    const perf = perfData ? spawn('perf', ['record', '-k', 'CLOCK_MONOTONIC', '-F', String(HZ), '--call-graph=dwarf,16384', '-p', String(p.pid), '-o', perfData], { stdio: ['ignore', 'inherit', 'inherit'] }) : null
    const closed = perf ? new Promise((r) => perf.on('close', r)) : Promise.resolve()
    const win = {}, marks = {}, cpu = {}, start = {}
    let buf = '', err = ''
    p.stderr.on('data', (d) => { err += d })
    p.stdout.on('data', (d) => {
      const t = now()
      buf += d
      const l = buf.split('\n'); buf = l.pop()
      for (const x of l) {
        const k = /^MARK (\d+) \[phase-(begin|end)\] (\w+)/.exec(x)
        if (k) { (marks[k[3]] ??= {})[k[2]] = Number(k[1]); continue }
        const m = /^\[phase-(begin|end)\] (\w+)/.exec(x)
        if (!m) continue
        ;(win[m[2]] ??= {})[m[1]] = t
        if (m[1] === 'begin') start[m[2]] = threads(p.pid)
        else cpu[m[2]] = diff(start[m[2]] ?? {}, threads(p.pid))
      }
    })
    p.on('close', async (code) => { if (perf) perf.kill('SIGINT'); await closed; end({ code, win, marks, cpu, err, pid: p.pid }) })
  })
}
const add = (m, k, v) => m.set(k, (m.get(k) || 0) + v)
function foldPerf(data, r) {
  const t = spawnSync('perf', ['script', '-i', data, '-F', 'comm,tid,time,ip,sym,dso', '--no-inline'], { encoding: 'utf8', maxBuffer: 1 << 30 }).stdout
  const per = Object.fromEntries(PHASES.map((ph) => [ph, new Map()]))
  for (const block of t.split('\n\n')) {
    const lines = block.split('\n').filter(Boolean)
    if (lines.length < 1) continue
    const h = /^\s*(.+?)\s+(\d+)\s+([\d.]+):/.exec(lines[0])
    if (!h) continue
    const at = Number(h[3]) * 1e6
    for (const ph of PHASES) {
      const w = r.win[ph]
      if (!w || at < w.begin || at > w.end) continue
      const frames = lines.slice(1).map((l) => {
        const f = /^\s*[0-9a-f]+\s+(.*) \(([^()]*)\)$/.exec(l)
        if (!f) return l.trim().slice(0, 100)
        return f[1] === '[unknown]' ? `[unknown]@${f[2].split('/').pop()}` : f[1].slice(0, 100)
      })
      add(per[ph], `${Number(h[2]) === r.pid ? 'main' : h[1].trim()};${frames.join(';')}`, 1e6 / HZ)
    }
  }
  return per
}
function foldProf(dir, r) {
  const per = Object.fromEntries(PHASES.map((ph) => [ph, new Map()]))
  const files = readdirSync(dir)
  // the main thread's profile is CPU.<date>.<time>.<pid>.0.<seq>.cpuprofile
  const main = files.find((f) => new RegExp(`\\.${r.pid}\\.0\\.\\d+\\.cpuprofile$`).test(f))
  if (!main) { console.log(`STEADY node NO MAIN PROFILE ${files.join(' ')}`); return per }
  const prof = JSON.parse(readFileSync(`${dir}/${main}`, 'utf8'))
  const byId = new Map(prof.nodes.map((n) => [n.id, n])), parent = new Map()
  for (const n of prof.nodes) for (const c of n.children ?? []) parent.set(c, n.id)
  const memo = new Map()
  const stack = (id) => {
    let s = memo.get(id)
    if (s !== undefined) return s
    const f = byId.get(id).callFrame
    const me = `${f.functionName || '(anon)'}|${f.url.replace(/^.*\/bench-work\/app\/tree\//, '')}:${f.lineNumber + 1}`
    const up = parent.get(id)
    s = up === undefined || byId.get(up).callFrame.functionName === '(root)' ? me : `${me};${stack(up)}`
    memo.set(id, s)
    return s
  }
  let at = prof.startTime
  for (let i = 0; i < prof.samples.length; i += 1) {
    at += prof.timeDeltas[i]
    for (const ph of PHASES) {
      const w = r.marks[ph]
      if (!w || at < w.begin || at > w.end) continue
      add(per[ph], stack(prof.samples[i]), prof.timeDeltas[i + 1] ?? 0)
    }
  }
  rmSync(dir, { recursive: true, force: true })
  return per
}
const all = []
for (let rep = 0; rep < reps; rep += 1) for (const n of sizes) {
  for (const a of ['node', 'nodeplain', ...arms.flatMap((x) => [x, `plain-${x}`])]) {
    const isNode = a.startsWith('node')
    const plain = a === 'nodeplain' || a.startsWith('plain-')
    const spec = a.startsWith('plain-') ? a.slice(6) : a
    const label = isNode ? a : (plain ? 'plain-' : '') + spec.slice(0, spec.indexOf(':'))
    const dir = `${W}/prof-${rep}-${n}`, data = `${W}/steady-${label}-${rep}-${n}.data`
    const cmd = isNode
      ? [NODE, ...(plain ? [] : ['--cpu-prof', `--cpu-prof-dir=${dir}`, '--cpu-prof-interval=250']), '--require', `${W}/marks.cjs`, '--import', 'tsx', bench]
      : [spec.slice(spec.indexOf(':') + 1)]
    const r = await lane(cmd, n, !isNode && !plain ? data : null)
    console.log(`STEADY ${label} msgs=${n} rep=${rep} exit=${r.code} ${PHASES.map((ph) => `${ph}: ${Object.entries(r.cpu[ph] ?? {}).map(([k, [u, s]]) => `${k}=${u.toFixed(2)}+${s.toFixed(2)}`).join(' ')}`).join(' | ')}`)
    if (r.code !== 0) console.log(`STEADY ${label} ERR ${r.err.split('\n').find((l) => /Error/.test(l)) ?? ''}`)
    const stacks = plain ? null : isNode ? foldProf(dir, r) : foldPerf(data, r)
    if (!isNode && !plain) rmSync(data, { force: true })
    all.push({ label, n, rep, exit: r.code, cpu: r.cpu, stacks: stacks && Object.fromEntries(Object.entries(stacks).map(([k, v]) => [k, [...v]])) })
    writeFileSync(`${W}/result/steady.json.gz`, gzipSync(JSON.stringify(all)))
  }
}
