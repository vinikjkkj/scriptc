// LAB ONLY: how often the client's child lookups repeat, who asks, how many nodes are alive. Every count comes from patched prototypes of the INSTALLED client.
import { realpathSync, writeSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
const out = (s) => writeSync(2, s + '\n')
const api = realpathSync(process.env.WT + '/packages/compiler/node_modules/typescript/dist/api/node')
const g = await import(pathToFileURL(api + '/node.generated.js').href)
const p = await import(pathToFileURL(api + '/protocol.js').href)
const RN = g.RemoteNode.prototype
const names = new Map(); const seen = new WeakMap(); const files = new WeakSet()
let calls = 0, distinct = 0, absent = 0, mat = 0, nfiles = 0, nodeSlots = 0, fileBytes = 0
const stacks = { getNamedChild: new Map(), forEachChild: new Map() }
const sample = (what) => {
  const lim = Error.stackTraceLimit; Error.stackTraceLimit = 14
  const e = {}; Error.captureStackTrace(e); Error.stackTraceLimit = lim
  const fr = e.stack.split('\n').slice(1).filter((l) => l.includes('/compiler/dist/')).slice(0, 3).map((l) => l.trim().replace(/^at /, '').replace(/\(?file:\S*\/compiler\/dist\//, '').replace(/:\d+\)?$/, ''))
  const k = fr.join(' < '); stacks[what].set(k, (stacks[what].get(k) ?? 0) + 1)
}
const gnc = RN.getNamedChild
RN.getNamedChild = function (name) {
  if (++calls % 9973 === 0) sample('getNamedChild')
  let r = names.get(name); if (!r) names.set(name, (r = { calls: 0, distinct: 0, absent: 0, bit: names.size }))
  r.calls++
  const order = p.childProperties[this.kind]?.indexOf(name) ?? -1
  if (order >= 0) { const m = seen.get(this) ?? 0; if (!(m & (1 << order))) { seen.set(this, m | (1 << order)); distinct++; r.distinct++ } }
  const v = gnc.call(this, name)
  if (v === undefined) { absent++; r.absent++ }
  return v
}
let fec = 0
const fe = RN.forEachChild
RN.forEachChild = function (a, b) { if (++fec % 9973 === 0) sample('forEachChild'); return fe.call(this, a, b) }
const goc = RN.getOrCreateChildAtNodeIndex
let goccalls = 0
RN.getOrCreateChildAtNodeIndex = function (i) {
  goccalls++
  const sf = this.sourceFile
  if (!files.has(sf)) { files.add(sf); nfiles++; nodeSlots += sf.nodes.length; fileBytes += sf.view.byteLength }
  if (!sf.nodes[i]) mat++
  return goc.call(this, i)
}
globalThis.__fpReport = () => {
  out(`CENSUS getNamedChild calls=${calls} distinct_present=${distinct} absent=${absent} forEachChild=${fec} getOrCreate=${goccalls} materialized=${mat} source_files_touched=${nfiles} node_slots=${nodeSlots} file_bytes=${fileBytes}`)
  for (const [n, r] of [...names].sort((a, b) => b[1].calls - a[1].calls).slice(0, 25)) out(`CENSUS prop ${n} calls=${r.calls} distinct=${r.distinct} absent=${r.absent}`)
  for (const [what, m] of Object.entries(stacks)) for (const [k, v] of [...m].sort((a, b) => b[1] - a[1]).slice(0, 30)) out(`CENSUS stack ${what} ${v} | ${k}`)
  for (const [n, d] of Object.entries(globalThis.__cnt ?? {})) out(`CENSUS fn ${n} calls=${d.calls} distinct_inputs=${d.distinct} non_null=${d.nonNull} answer_changed=${d.changed} inclusive_ms=${Math.round(d.ms)} bindings=${d.bindings ?? ''} ${d.sizes ?? ''}`)
  const dc = globalThis.__dc
  if (dc) {
    out(`CENSUS canDynCheckTo calls=${dc.calls} distinct_types=${dc.types} nested=${dc.nested} repeat_same_answer_same_sizes=${dc.same} answer_changed=${dc.changed}`)
    for (const [k, v] of [...dc.stacks].sort((a, b) => b[1].n - a[1].n).slice(0, 20)) out(`CENSUS stack canDynCheckTo calls=${v.n} nested=${v.nested} | ${k}`)
  }
}
