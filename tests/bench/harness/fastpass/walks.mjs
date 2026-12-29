// LAB ONLY: every traversal of the client AST (node.forEachChild and walkPreorder): starts, nodes visited, distinct nodes, inclusive time.
// A walk is the callback's source text; a call made while that walk is already running continues it. Time includes everything the walk runs
// (nested walks too) and this census' own cost, so it ranks walks; real seconds come from the clean profile.
import { writeSync } from 'node:fs'
const out = (s) => writeSync(2, s + '\n')
const byFn = new WeakMap(); const bySrc = new Map()
let bigFile = null; let hooked = false
const frames = (n) => {
  const lim = Error.stackTraceLimit; Error.stackTraceLimit = 40
  const e = {}; Error.captureStackTrace(e); Error.stackTraceLimit = lim
  return e.stack.split('\n').slice(1).filter((l) => (l.includes('/compiler/dist/') && !/ts7\/(ast|node-child-reads)\.js/.test(l)) || l.includes('labPlantedWalker'))
    .slice(0, n).map((l) => l.trim().replace(/^at /, '').replace(/\(?file:\S*\/compiler\/dist\//, ' ').replace(/:\d+\)?$/, '')).join(' < ') || '(no compiler frame)'
}
const recOf = (fn) => {
  let r = byFn.get(fn)
  if (r) return r
  const src = String(fn)
  r = bySrc.get(src)
  if (!r) bySrc.set(src, (r = { id: bySrc.size, label: frames(2), starts: 0, visits: 0, distinct: 0, ms: 0, depth: 0, callers: new Map() }))
  byFn.set(fn, r)
  return r
}
const visit = (r, node) => {
  r.visits++
  const w = '__w' + (r.id >>> 5), bit = 1 << (r.id & 31), m = node[w] | 0
  if ((m & bit) === 0) { node[w] = m | bit; r.distinct++ }
}
const run = (r, body) => {
  const outer = r.depth === 0
  let t = 0
  if (outer) {
    r.starts++
    if (r.starts % 499 === 1) { const c = frames(5); r.callers.set(c, (r.callers.get(c) ?? 0) + 1) }
    t = performance.now()
  }
  r.depth++
  try { return body() } finally { r.depth--; if (outer) r.ms += performance.now() - t }
}
globalThis.__walkHook = (proto) => {
  hooked = true
  const d = Object.getOwnPropertyDescriptor(proto, 'forEachChild'); const orig = d.value
  Object.defineProperty(proto, 'forEachChild', { ...d, value: function (visitNode, visitList) {
    if (globalThis.__inPre) return orig.call(this, visitNode, visitList)
    if (bigFile === null && this.parent === undefined && this.end > 100000) bigFile = this
    const r = recOf(visitNode)
    return run(r, () => orig.call(this, (c) => { visit(r, c); return visitNode(c) }, visitList))
  } })
}
globalThis.__pre = (walk, root, cb) => { const r = recOf(cb); return run(r, () => walk(root, (n, depth) => { visit(r, n); return cb(n, depth) })) }
globalThis.__fpReport = () => {
  function labPlantedWalker() { const v = (n) => { n.forEachChild(v) }; for (let i = 0; i < 1000; i++) bigFile.forEachChild(v) }
  out(`WALKHOOK installed=${hooked} planted_file=${bigFile?.fileName}`)
  if (bigFile) labPlantedWalker()
  const all = [...bySrc.values()]
  const line = (tag, r) => out(`${tag} starts=${r.starts} visits=${r.visits} distinct=${r.distinct} ratio=${(r.visits / (r.distinct || 1)).toFixed(1)} ms=${Math.round(r.ms)} | ${r.label}`)
  out(`WALKTOTAL walks=${all.length} visits=${all.reduce((a, r) => a + r.visits, 0)}`)
  for (const r of all.filter((r) => r.visits >= 100000).sort((a, b) => b.visits / b.distinct - a.visits / a.distinct).slice(0, 40)) line('WALKRATIO', r)
  for (const r of [...all].sort((a, b) => b.ms - a.ms).slice(0, 60)) {
    line('WALKTIME', r)
    for (const [c, n] of [...r.callers].sort((a, b) => b[1] - a[1]).slice(0, 4)) out(`WALKCALLER ~${n * 499} | ${c}`)
  }
}
