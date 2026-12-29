// calls.mjs RESULT_DIR (LAB, viewlayout): every function's call count, base against cand, with base run twice as the noise arm (A/A).
import { readFileSync, existsSync } from 'node:fs'
function parseCallgrind(text) {
  const names = new Map(), self = new Map(), calls = new Map()
  let cur = null, callee = null, skip = false, total = null, summary = null
  const nameOf = (rest) => { // "(id) name" defines, "(id)" references
    const m = /^\((\d+)\)(?: (.*))?$/.exec(rest)
    if (!m) return rest
    if (m[2] !== undefined) names.set(m[1], m[2])
    return names.get(m[1]) ?? `?${m[1]}`
  }
  for (const line of text.split('\n')) {
    if (line === '') continue
    const c = line.charCodeAt(0)
    if (c >= 48 && c <= 57 || c === 43 || c === 45 || c === 42) { // cost line: "<pos> <cost>"
      const sp = line.indexOf(' ')
      if (sp < 0) continue
      if (skip) { skip = false; continue } // the line after calls= is the inclusive cost of that call, not self
      const v = Number(line.slice(sp + 1).split(' ')[0])
      if (cur !== null && Number.isFinite(v)) self.set(cur, (self.get(cur) ?? 0) + v)
      continue
    }
    if (line.startsWith('fn=')) cur = nameOf(line.slice(3))
    else if (line.startsWith('cfn=')) callee = nameOf(line.slice(4))
    else if (line.startsWith('calls=')) { const n = Number(line.slice(6).split(' ')[0]); calls.set(callee, (calls.get(callee) ?? 0) + n); skip = true }
    else if (line.startsWith('totals:')) total = Number(line.slice(7).trim().split(' ')[0])
    else if (line.startsWith('summary:')) summary = Number(line.slice(8).trim().split(' ')[0])
  }
  let sum = 0; for (const v of self.values()) sum += v
  return { self, calls, total: total ?? summary, sum }
}
const dir = process.argv[2], arms = {}
for (const l of ['base', 'base-aa', 'cand', 'cand-skip']) {
  const f = `${dir}/${l}.callgrind.out`
  if (!existsSync(f)) { console.log(`CALLS missing ${l}`); continue }
  const p = parseCallgrind(readFileSync(f, 'utf8')), c = new Map()
  for (const [n, v] of p.calls) { const k = String(n).replace(/'\d+$/, ''); c.set(k, (c.get(k) ?? 0) + v) }
  arms[l] = c
  console.log(`CALLS arm ${l}: total_Ir=${p.total} functions=${c.size} calls=${[...c.values()].reduce((a, b) => a + b, 0)}`)
}
const get = (l, k) => arms[l]?.get(k) ?? 0
if (arms.base && arms['base-aa'] && arms.cand) {
  const names = new Set([...arms.base.keys(), ...arms['base-aa'].keys(), ...arms.cand.keys()])
  const rows = [], noisy = []
  for (const k of names) {
    const b = get('base', k), a = get('base-aa', k), c = get('cand', k)
    const lo = Math.min(a, b), hi = Math.max(a, b), noise = hi - lo
    if (noise > 0) noisy.push(k)
    // outside the two base runs by more than their own distance (and 1% for a noisy one)
    const slack = noise === 0 ? 0 : Math.max(noise, Math.ceil(hi * 0.01))
    if (c < lo - slack || c > hi + slack) rows.push([k, b, a, c])
  }
  console.log(`CALLS functions=${names.size} equal-in-all-three=${names.size - noisy.length - rows.filter((r) => r[1] === r[2]).length} noisy-in-A/A=${noisy.length} differ=${rows.length}`)
  rows.sort((x, y) => Math.abs(y[3] - y[1]) - Math.abs(x[3] - x[1]))
  for (const [k, b, a, c] of rows.slice(0, 600)) console.log(`DIFF base=${b} base-aa=${a} cand=${c} ${k.slice(0, 160)}`)
  // a function that stopped being called altogether is the case asked for: list every one, whatever the noise
  for (const k of names) if (get('base', k) > 0 && get('base-aa', k) > 0 && get('cand', k) === 0) console.log(`GONE base=${get('base', k)} ${k.slice(0, 160)}`)
  for (const k of names) if (get('base', k) === 0 && get('base-aa', k) === 0 && get('cand', k) > 0) console.log(`NEW cand=${get('cand', k)} ${k.slice(0, 160)}`)
}
for (const k of new Set(Object.values(arms).flatMap((m) => [...m.keys()]).filter((k) => /labSecondListener/.test(k)))) console.log(`CONTROL ${k.slice(0, 120)} ${Object.keys(arms).map((l) => `${l}=${get(l, k)}`).join(' ')}`)
