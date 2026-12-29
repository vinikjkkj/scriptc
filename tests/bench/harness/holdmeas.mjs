// LAB: what the text-hold measurement adds to ordermeas: the resident pages of the program's code by tier of its order file.
import { readFileSync, openSync, readSync, closeSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { basename } from 'node:path'
let cache = new Map()
function symbolsOf(exe, orderFile) {
  const key = `${exe} ${orderFile}`
  if (cache.has(key)) return cache.get(key)
  const top = new Set(), ranked = new Set()
  let tiers = 0
  for (const l of readFileSync(orderFile, 'utf8').split('\n')) {
    if (l.startsWith('# tier:')) { tiers++; continue }
    if (l === '' || l.startsWith('#')) continue
    ranked.add(l)
    if (tiers === 1) top.add(l)
  }
  const nm = spawnSync('nm', ['-n', '--defined-only', exe], { encoding: 'utf8', maxBuffer: 1 << 28 })
  const syms = (nm.stdout || '').split('\n').map((l) => l.split(' ')).filter((a) => /^[tTwW]$/.test(a[1])).map((a) => [Number('0x' + a[0]), a[2]])
  const found = syms.filter((s) => top.has(s[1])).length
  if (tiers < 1 || top.size === 0 || found === 0) throw new Error(`tiers: unusable (tier headers=${tiers} top=${top.size} symbols=${syms.length} top found=${found}, nm rc ${nm.status})`)
  console.log(`ORDERTIERS ${basename(exe)}: tiers=${tiers} top=${top.size} ranked=${ranked.size} symbols=${syms.length} top-found=${found}`)
  const h = Buffer.alloc(18); const fd = openSync(exe, 'r'); readSync(fd, h, 0, 18, 0); closeSync(fd)
  const v = { syms, top, ranked, pie: h.readUInt16LE(16) === 3 }
  cache.set(key, v)
  return v
}
/* kB of resident code pages: with a top-tier function on the page, with a lower ranked one only, with none */
export function textTiers(pid, exe, orderFile) {
  try {
    const t = symbolsOf(exe, orderFile)
    const maps = readFileSync(`/proc/${pid}/maps`, 'utf8').split('\n').map((l) => l.split(/\s+/)).filter((a) => a[5] && a[5].endsWith('/' + basename(exe)))
    const base = t.pie ? Number('0x' + maps.find((a) => a[2] === '00000000')[0].split('-')[0]) : 0
    const out = { total: 0, top: 0, lower: 0, cold: 0 }
    const fd = openSync(`/proc/${pid}/pagemap`, 'r')
    for (const m of maps) {
      if (!m[1].includes('x')) continue
      const [lo, hi] = m[0].split('-').map((x) => Number('0x' + x))
      const b = Buffer.alloc(((hi - lo) / 4096) * 8)
      readSync(fd, b, 0, b.length, (lo / 4096) * 8)
      for (let i = 0; i * 8 < b.length; i++) {
        if ((b[i * 8 + 7] & 0x80) === 0) continue
        const from = lo + i * 4096 - base, to = from + 4096
        let l = 0, r = t.syms.length - 1
        while (l < r) { const mid = (l + r + 1) >> 1; if (t.syms[mid][0] <= from) l = mid; else r = mid - 1 }
        let cls = 'cold'
        for (let k = l; k < t.syms.length && t.syms[k][0] < to; k++) {
          if (t.top.has(t.syms[k][1])) { cls = 'top'; break }
          if (t.ranked.has(t.syms[k][1])) cls = 'lower'
        }
        out[cls] += 4; out.total += 4
      }
    }
    closeSync(fd)
    return out
  } catch (e) { console.log(`TIERS failed: ${e}`); process.exitCode = 1; return null }
}
const med = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : 0 }
export const tierRow = (rows) => ['total', 'top', 'lower', 'cold'].map((c) => `${c}=${med(rows.filter(Boolean).map((r) => r[c]))}`).join(' ')
