// LAB ONLY (slice buildgap): sums what patch-preds.py times, per phase and per caller, without a profiler; fingerprints the IR around
// the emitter and the native stage; reports a predicate whose answer changed for the same module.
import { writeSync } from 'node:fs'
import { ChildProcess } from 'node:child_process'
const out = (s) => writeSync(1, s + '\n')
let depth = 0, calls = new Map(), who = new Map(), outer = 0, outerV = 0, spawnMs = 0, spawns = 0, fpMs = 0
const PRED = /^(module|coroPlans)/
const visits = () => globalThis.__labVisits?.() ?? 0
const answers = new WeakMap()
let mod
const bump = (m, k, ms, v) => { const e = m.get(k) ?? [0, 0, 0]; e[0]++; e[1] += ms; e[2] += v; m.set(k, e) }
const group = (frame) => /backend\/emission\//.test(frame) ? 'emitter-c' : /backend\/llvm\//.test(frame) ? 'emitter-llvm' : /ir\/validate/.test(frame) ? 'validator'
  : /compiler\/dist\/index\.js/.test(frame) ? 'native-stage' : /frontend\//.test(frame) ? 'lowering' : /ir\/nodes/.test(frame) ? 'nested'
  : /backend\/cc/.test(frame) ? 'cc' : /compiler\/dist\/ir\//.test(frame) ? 'ir-pass' : 'other'
function fingerprint(at) {
  const t = performance.now()
  let h = 0x811c9dc5 | 0, n = 0
  const str = (s) => { for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193); h = Math.imul(h ^ 31, 0x01000193) }
  const walk = (v) => {
    if (v === null || typeof v !== 'object') { str(typeof v === 'string' ? v : String(v)); return }
    n++
    if (v instanceof Map) { str('%map' + v.size); return }
    if (v instanceof Set) { str('%set' + v.size); return }
    for (const k of Object.keys(v)) { str(k); walk(v[k]) }
    str('}')
  }
  try { walk(mod); out(`PREDFP ${at} hash=${(h >>> 0).toString(16)} objects=${n}`) } catch (e) { out(`PREDFP ${at} failed ${e.message}`) }
  fpMs += performance.now() - t
}
globalThis.__lab = {
  enter: (name, a) => {
    if (name === 'emitModuleProgram' || name === 'emitLlvmBlocks') { mod = a[0]; fingerprint('before-emit') }
    if (name === 'programNativeFeatures') fingerprint('before-features')
    const limit = Error.stackTraceLimit; Error.stackTraceLimit = 5
    const frame = PRED.test(name) ? (new Error().stack.split('\n')[3] ?? '') : ''
    Error.stackTraceLimit = limit
    if (PRED.test(name)) depth++
    return { t: performance.now(), v: visits(), frame, a0: a[0] }
  },
  leave: (name, s, r) => {
    const ms = performance.now() - s.t, v = visits() - s.v
    bump(calls, name, ms, v)
    if (!PRED.test(name)) return
    const g = group(s.frame)
    if (--depth === 0) { outer += ms; outerV += v; bump(who, g, ms, v); bump(calls, `${name} <${g}>`, ms, v) }
    if (typeof r === 'boolean' && s.a0 !== null && typeof s.a0 === 'object') {
      let m = answers.get(s.a0); if (!m) answers.set(s.a0, (m = new Map()))
      if (m.has(name) && m.get(name) !== r) out(`PREDFLIP ${name} ${m.get(name)} -> ${r}`)
      m.set(name, r)
    }
  },
}
const spawn = ChildProcess.prototype.spawn
ChildProcess.prototype.spawn = function (o) { const t = performance.now(); try { return spawn.call(this, o) } finally { spawnMs += performance.now() - t; spawns++ } }
let last = performance.now()
const flush = (phase) => {
  const now = performance.now()
  out(`PREDPHASE ${phase} span_s=${((now - last - fpMs) / 1000).toFixed(2)} preds_s=${(outer / 1000).toFixed(2)} visits_m=${(outerV / 1e6).toFixed(1)} spawn_s=${(spawnMs / 1000).toFixed(2)} spawns=${spawns} fingerprint_s=${(fpMs / 1000).toFixed(2)} rss_mb=${Math.round(process.memoryUsage().rss / 1e6)}`)
  for (const [g, [c, ms, v]] of who) out(`PREDWHO ${phase} ${g} calls=${c} s=${(ms / 1000).toFixed(2)} visits_m=${(v / 1e6).toFixed(1)}`)
  for (const [n, [c, ms, v]] of [...calls].sort((a, b) => b[1][1] - a[1][1])) if (ms >= 100 || n.includes('<')) out(`PREDCALL ${phase} ${(ms / 1000).toFixed(2)} calls=${c} visits_m=${(v / 1e6).toFixed(2)} ${n}`)
  calls = new Map(); who = new Map(); outer = 0; outerV = 0; spawnMs = 0; spawns = 0; fpMs = 0; last = performance.now()
}
globalThis.__scrPhaseTap = (n) => {
  if (n === 'fe.validate') flush('to-validate-end')
  if (n === 'emit.c' || n === 'emit.llvm') { fingerprint('after-emit'); flush('emit') }
  if (/^cc\.(nocache|miss|hit|objonly)$/.test(n)) { fingerprint('end'); flush('stretch'); process.exit(0) }
}
