// LAB ONLY: calls, distinct (node, read) pairs, back-to-back repeats and sampled callers of each read of the client AST.
import { writeSync } from 'node:fs'
const out = (s) => writeSync(2, s + '\n')
const BIT = { kind: 1, text: 2, expression: 4, isIdentifier: 8, forEach: 16 }
const K = new Map(); const named = new Map(); let someNode
const state = (k) => { let s = K.get(k); if (!s) K.set(k, (s = { calls: 0, distinct: 0, b2b: 0, last: null, lastName: '', callers: new Map() })); return s }
globalThis.__rd = (k, node, name) => {
  const s = state(k)
  s.calls++
  let repeat
  if (k === 'namedChild') {
    let set = named.get(name); if (!set) named.set(name, (set = new WeakSet()))
    repeat = set.has(node); if (!repeat) set.add(node)
  } else {
    const m = node.__rm | 0; repeat = (m & BIT[k]) !== 0; if (!repeat) node.__rm = m | BIT[k]
    if (k === 'kind') someNode = node
  }
  if (!repeat) s.distinct++
  const same = s.last === node && s.lastName === name
  if (same) s.b2b++
  s.last = node; s.lastName = name
  if (s.calls % 99991 === 0) {
    const lim = Error.stackTraceLimit; Error.stackTraceLimit = 24
    const e = {}; Error.captureStackTrace(e); Error.stackTraceLimit = lim
    const fr = e.stack.split('\n').slice(1).filter((l) => l.includes('/compiler/dist/') && !l.includes('/frontend/ts7/')).slice(0, 3).map((l) => l.trim().replace(/^at /, '').replace(/\(?file:\S*\/compiler\/dist\//, '').replace(/:\d+\)?$/, ''))
    const key = fr.join(' < ') || '(no compiler frame)'
    let c = s.callers.get(key); if (!c) s.callers.set(key, (c = { n: 0, repeat: 0, b2b: 0 }))
    c.n++; if (repeat) c.repeat++; if (same) c.b2b++
  }
}
globalThis.__fpReport = () => {
  for (const [k, s] of K) {
    out(`READS ${k} calls=${s.calls} distinct=${s.distinct} back_to_back=${s.b2b}`)
    for (const [key, c] of [...s.callers].sort((a, b) => b[1].n - a[1].n).slice(0, 15)) out(`READS caller ${k} calls~${c.n * 99991} repeat~${c.repeat * 99991} b2b~${c.b2b * 99991} | ${key}`)
  }
  // positive control: a planted loop on one node must be counted, all of it as repeats
  const s = state('kind'); const a = s.calls, d = s.distinct, b = s.b2b
  for (let i = 0; i < 1000; i++) void someNode.kind
  out(`READS control planted=1000 calls+=${s.calls - a} distinct+=${s.distinct - d} back_to_back+=${s.b2b - b}`)
}
