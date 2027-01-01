// lab/cpucore: marg.mjs SIZES REPS STORE node|label:binary... (SIZES = "2000,4000,8000"). CPU of the client process per phase at several
// session sizes, all on ONE runner and interleaved, and the MARGINAL cost per message between consecutive sizes. CPU comes from
// /proc/<pid>/stat (all threads) read when the phase marker arrives.
import { spawn, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
const NODE = process.env.BENCH_NODE || 'node', TREE = process.env.TREE
const [sizesArg, repsArg, store, ...arms] = process.argv.slice(2)
const sizes = sizesArg.split(',').map(Number), reps = Number(repsArg)
const HZ = Number(spawnSync('getconf', ['CLK_TCK'], { encoding: 'utf8' }).stdout) || 100
const cpu = (pid) => {
  try {
    const s = readFileSync(`/proc/${pid}/stat`, 'utf8')
    const f = s.slice(s.lastIndexOf(')') + 2).split(' ')
    return (Number(f[11]) + Number(f[12])) / HZ
  } catch { return NaN }
}
// resident memory when a phase ends: the peak so far (VmHWM) and the anonymous part now (heap and arenas, without file-backed pages)
const mem = (pid) => {
  try {
    const hwm = /VmHWM:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))?.[1]
    const anon = /^Anonymous:\s+(\d+)/m.exec(readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8'))?.[1]
    return { hwm, anon }
  } catch { return null }
}
function lane(cmd, n) {
  // every run starts from an empty database, as run.mjs does: postgres has no zapo_test until someone makes it
  if (store !== 'memory' && spawnSync(NODE, [`${process.env.BENCH_DIR}/harness/resetdb.mjs`, store], { stdio: 'inherit' }).status !== 0) process.exit(3)
  return new Promise((end) => {
    const p = spawn(cmd[0], cmd.slice(1), { cwd: TREE, env: { ...process.env, ZAPO_BENCH_STORE: store, ZAPO_BENCH_JSON: '1', ZAPO_BENCH_MESSAGES: String(n) }, stdio: ['ignore', 'pipe', 'pipe'] })
    const begin = {}, out = {}, held = {}
    let buf = '', err = ''
    p.stderr.on('data', (d) => { err += d })
    p.stdout.on('data', (d) => {
      buf += d
      const l = buf.split('\n'); buf = l.pop()
      for (const x of l) {
        const m = /^\[phase-(begin|end)\] (\w+)/.exec(x)
        if (!m) continue
        if (m[1] === 'begin') { begin[m[2]] = cpu(p.pid); out.setup ??= begin[m[2]] } else { out[m[2]] = cpu(p.pid) - begin[m[2]]; const v = mem(p.pid); if (v) held[m[2]] = v }
      }
    })
    p.on('close', (code) => end({ code, out, held, err }))
  })
}
const got = {}
// split run: job J of several. Rep numbers are global ((J-1)*reps + r) so the lines of all jobs can be concatenated; the binaries swap places on odd reps.
const job = Number(process.env.MARG_JOB || 1)
const nodeArm = arms.filter((a) => a === 'node'), binArms = arms.filter((a) => a !== 'node')
const order = (g) => [...nodeArm, ...binArms.slice(g % binArms.length), ...binArms.slice(0, g % binArms.length)]
for (let r = 0; r < reps; r += 1) for (const n of sizes) for (const a of order((job - 1) * reps + r)) {
  const isNode = a === 'node'
  const label = isNode ? 'node' : a.slice(0, a.indexOf(':'))
  const cmd = isNode ? [NODE, '--import', 'tsx', `packages/fake-server/bench-messaging-${store}/messaging.bench.ts`] : [a.slice(a.indexOf(':') + 1)]
  const res = await lane(cmd, n)
  console.log(`MARGRAW ${label} msgs=${n} rep=${(job - 1) * reps + r} exit=${res.code} ${Object.entries(res.out).map(([k, v]) => `${k}=${v.toFixed(2)}`).join(' ')} job=${job}`)
  for (const [ph, v] of Object.entries(res.held)) console.log(`MARGMEM ${label} ${ph} msgs=${n} rep=${(job - 1) * reps + r} job=${job} hwm_kb=${v.hwm} anon_kb=${v.anon}`)
  // LAB: the replaced codec's own counters (last line it printed)
  const calls = [...res.err.matchAll(/LABCODEC \w+ enc=(\d+) dec=(\d+)(?: left=(\d+))?/g)].at(-1)
  console.log(`MARGCALLS ${label} msgs=${n} rep=${(job - 1) * reps + r} job=${job} enc=${calls?.[1] ?? 0} dec=${calls?.[2] ?? 0} left=${calls?.[3] ?? 0}`)
  if (res.code !== 0) console.log(`MARGERR ${label} msgs=${n} ${res.err.split('\n').find((l) => /Error/.test(l)) ?? ''}`)
  else ((got[label] ??= {})[n] ??= []).push(res.out)
}
const median = (v) => [...v].sort((x, y) => x - y)[Math.floor(v.length / 2)]
for (const [label, bySize] of Object.entries(got)) {
  const phases = Object.keys(Object.values(bySize)[0][0])
  for (const ph of phases) {
    const med = sizes.map((n) => (bySize[n] ? median(bySize[n].map((o) => o[ph])) : NaN))
    const marg = sizes.slice(1).map((n, i) => `${sizes[i]}->${n}=${(((med[i + 1] - med[i]) / (n - sizes[i])) * 1e6).toFixed(0)}us`)
    console.log(`MARGSUM ${label} ${ph} cpu_s=${med.map((x) => x.toFixed(2)).join('/')} ${ph === 'setup' ? '' : `marginal ${marg.join(' ')}`}`)
  }
}
