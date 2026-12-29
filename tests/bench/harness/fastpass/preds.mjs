// LAB ONLY (slice buildgap): sums what patch-preds.py times, per phase of the build, without a profiler.
import { writeSync } from 'node:fs'
import { ChildProcess } from 'node:child_process'
const out = (s) => writeSync(1, s + '\n')
const t0 = performance.now()
let depth = 0, calls = new Map(), outer = 0, spawnMs = 0, spawns = 0
const add = (n, ms) => { const e = calls.get(n) ?? [0, 0]; e[0]++; e[1] += ms; calls.set(n, e) }
const PRED = /^(module|coroPlans)/
globalThis.__lab = {
  enter: (n) => { if (PRED.test(n)) depth++; return performance.now() },
  leave: (n, t) => { const ms = performance.now() - t; add(n, ms); if (PRED.test(n) && --depth === 0) outer += ms },
}
const spawn = ChildProcess.prototype.spawn
ChildProcess.prototype.spawn = function (o) { const t = performance.now(); try { return spawn.call(this, o) } finally { spawnMs += performance.now() - t; spawns++ } }
let last = t0
const flush = (phase) => {
  const now = performance.now()
  out(`PREDPHASE ${phase} span_s=${((now - last) / 1000).toFixed(2)} preds_s=${(outer / 1000).toFixed(2)} spawn_s=${(spawnMs / 1000).toFixed(2)} spawns=${spawns} rss_mb=${Math.round(process.memoryUsage().rss / 1e6)}`)
  for (const [n, [c, ms]] of [...calls].sort((a, b) => b[1][1] - a[1][1])) if (ms >= 100) out(`PREDCALL ${phase} ${(ms / 1000).toFixed(2)} calls=${c} ${n}`)
  calls = new Map(); outer = 0; spawnMs = 0; spawns = 0; last = now
}
globalThis.__scrPhaseTap = (n) => {
  if (n === 'fe.validate') flush('to-validate-end')
  if (n === 'emit.c' || n === 'emit.llvm') flush('emit')
  if (/^cc\.(nocache|miss|hit|objonly)$/.test(n)) { flush('stretch'); process.exit(0) }
}
