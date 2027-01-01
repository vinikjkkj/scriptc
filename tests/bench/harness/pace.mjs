// pace.mjs <program> <reps> <label:bin[,K=V...]>... (LAB): resident after setup, in paced traffic, after 60 s of silence, peak; CPU (ns, all threads) of the burst
// and of the paced window. Arms rotate inside each rep. ECHO=1: also print the program's [cyw] and marker lines.
import { spawn, spawnSync } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
const NODE = process.env.BENCH_NODE || 'node', TREE = process.env.TREE, ROOT = process.env.BENCH_DIR
const [program, repsArg, ...specs] = process.argv.slice(2)
const store = program.replace('messaging-', '')
const arms = specs.map((s) => { const [head, ...kv] = s.split(','); const i = head.indexOf(':'); return { label: head.slice(0, i), bin: head.slice(i + 1), env: Object.fromEntries(kv.map((p) => p.split('='))) } })
const cpu = (pid) => { // ms on CPU, summed over the threads alive now (the threads of these programs live as long as the process)
  try { return readdirSync(`/proc/${pid}/task`).reduce((s, t) => s + Number(readFileSync(`/proc/${pid}/task/${t}/schedstat`, 'utf8').split(' ')[0]), 0) / 1e6 } catch { return NaN }
}
const mem = (pid) => {
  try {
    const s = readFileSync(`/proc/${pid}/status`, 'utf8'), g = (k) => Number(new RegExp(`${k}:\\s+(\\d+)`).exec(s)?.[1])
    return { rss: g('VmRSS'), hwm: g('VmHWM') }
  } catch { return { rss: NaN, hwm: NaN } }
}
function lane(arm) {
  if (store !== 'memory' && spawnSync(NODE, [`${ROOT}/harness/resetdb.mjs`, store], { stdio: 'inherit' }).status !== 0) process.exit(3)
  return new Promise((end) => {
    const p = spawn(arm.bin, [], { cwd: TREE, env: { ...process.env, ...arm.env, ZAPO_BENCH_STORE: store, ZAPO_BENCH_JSON: '1', ZAPO_BENCH_PACE: '1' }, stdio: ['ignore', 'pipe', 'pipe'] })
    const r = {}, paced = []
    let c0, c1, p0, timer, out = '', err = ''
    const line = (x) => {
      if (process.env.ECHO === '1' && /^(\[cyw|\[phase-|LABPACE)/.test(x)) console.log(`ECHO ${program} ${x}`)
      if (x.startsWith('[phase-begin]') && c0 === undefined) { c0 = cpu(p.pid); r.setup_rss = mem(p.pid).rss }
      else if (x.startsWith('[phase-end]')) c1 = cpu(p.pid)
      else if (x === 'LABPACE paced-begin') { p0 = cpu(p.pid); timer = setInterval(() => paced.push(mem(p.pid).rss), 500) }
      else if (x === 'LABPACE paced-end') { clearInterval(timer); r.paced_cpu = cpu(p.pid) - p0; r.paced_rss = Math.round(paced.reduce((s, v) => s + v, 0) / paced.length) }
      else if (x === 'LABPACE silence-end') { const m = mem(p.pid); r.silent_rss = m.rss; r.hwm = m.hwm; r.burst_cpu = c1 - c0 }
    }
    p.stdout.on('data', (d) => { out += d; const l = out.split('\n'); out = l.pop(); l.forEach(line) })
    p.stderr.on('data', (d) => { err += d; const l = err.split('\n'); err = l.pop(); l.forEach(line) })
    const kill = setTimeout(() => p.kill('SIGKILL'), 600e3)
    p.on('close', (code) => { clearTimeout(kill); clearInterval(timer); end({ code, r }) })
  })
}
for (let rep = 0; rep < Number(repsArg); rep++) {
  for (let i = 0; i < arms.length; i++) {
    const arm = arms[(i + rep) % arms.length]
    const { code, r } = await lane(arm)
    console.log(`PACE ${program} rep=${rep} arm=${arm.label} exit=${code} ${['setup_rss', 'paced_rss', 'silent_rss', 'hwm', 'burst_cpu', 'paced_cpu'].map((k) => `${k}=${r[k] === undefined ? 'NA' : Math.round(r[k] * 100) / 100}`).join(' ')}`)
  }
}
