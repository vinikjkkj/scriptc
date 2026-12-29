// LAB (ram10): when does a messaging bench peak, and which quiet passes and trims run before it. Arms alternate per rep; stats on, so not a timing lane.
import { spawn, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
const W = process.env.BENCH_WORK, ROOT = process.env.BENCH_DIR, NODE = process.env.BENCH_NODE || 'node', TREE = process.env.TREE
const [store, repsArg, ...arms] = process.argv.slice(2)
async function one(label, bin, rep) {
  if (spawnSync(NODE, [`${ROOT}/harness/resetdb.mjs`, store], { stdio: 'inherit' }).status !== 0) process.exit(3)
  const t0 = Date.now(), at = () => ((Date.now() - t0) / 1000).toFixed(2)
  const p = spawn(bin, [], { cwd: TREE, env: { ...process.env, ZAPO_BENCH_STORE: store, ZAPO_BENCH_JSON: '1', BENCH_IDS_FILE: `${W}/${label}.${rep}.ids`, SCR_IDLE_COLLECT_STAT: '1', SCR_HEAP_TRIM_STAT: '1' } })
  let hwm = 0, tPeak = 0, anonAtPeak = 0, lastAnon = 0, tail = ''
  const rises = [], events = []
  const tick = setInterval(() => {
    let s; try { s = readFileSync(`/proc/${p.pid}/status`, 'utf8') } catch { return }
    const h = Number(/VmHWM:\s+(\d+)/.exec(s)?.[1] ?? 0)
    lastAnon = Number(/RssAnon:\s+(\d+)/.exec(s)?.[1] ?? 0)
    if (h > hwm) { if (h >= hwm + 512) rises.push(`${at()}:${h}`); hwm = h; tPeak = at(); anonAtPeak = lastAnon }
  }, 20)
  p.stdout.on('data', () => {})
  p.stderr.on('data', (d) => {
    const lines = (tail + d).split('\n'); tail = lines.pop()
    for (const l of lines) if (/^\[(idlecollect|heaptrim)\]/.test(l)) events.push([at(), l])
  })
  const code = await new Promise((res) => p.on('close', (c, s) => res(c ?? s)))
  clearInterval(tick)
  const passes = events.filter((e) => e[1].startsWith('[idlecollect]'))
  const trims = events.filter((e) => e[1].startsWith('[heaptrim]'))
  const before = (xs) => xs.filter((e) => Number(e[0]) <= Number(tPeak)).length
  console.log(`PEAK ${label} rep=${rep} exit=${code} hwm=${hwm} tpeak=${tPeak} total=${at()} anonAtPeak=${anonAtPeak} passes=${passes.length} passesBeforePeak=${before(passes)} weight=${passes.filter((e) => e[1].includes('why=weight')).length} trimLines=${trims.length} trimsBeforePeak=${before(trims)}`)
  console.log(`PASSES ${label} rep=${rep} ${passes.map((e) => `${e[0]}:${e[1].replace('[idlecollect] ', '').replaceAll(' ', ',')}`).join(' | ')}`)
  console.log(`TRIMS ${label} rep=${rep} ${trims.map((e) => `${e[0]}:${(e[1].match(/->|releasedKiB=\S+|commitKiB=\S+/g) ?? []).join('')}`).join(' ').slice(0, 3000)}`)
  console.log(`RISES ${label} rep=${rep} ${rises.join(' ')}`)
}
for (let rep = 0; rep < Number(repsArg); rep++) {
  const order = rep % 2 ? [...arms].reverse() : arms
  for (const a of order) await one(a.slice(0, a.indexOf(':')), a.slice(a.indexOf(':') + 1), rep)
}
