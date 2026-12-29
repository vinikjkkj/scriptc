// cycwalk.mjs (LAB): the collector's walk inside the paced window, by kind, from the LRV/LRT lines of a runtime built with the walk census
import { spawnSync } from 'node:child_process'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
export const feed = (state, line) => {
  const p = line.split(' ')
  if (p[0] === 'LRV') state.v[p[1]] = Number(p[2])
  else if (p[0] === 'LRE') state.e[p[1] + ' ' + p[2]] = Number(p[3])
  else if (p[0] === 'LRT') { state.passes = Number(p[1]); state.roots = Number(p[2]); state.all = Number(p[6]) }
}
export const copy = (s) => ({ v: { ...s.v }, e: { ...s.e }, passes: s.passes, roots: s.roots, all: s.all })
export function report(bin, begin, end, msgs) {
  const nm = spawnSync('nm', [bin], { maxBuffer: 1 << 28 }).stdout.toString().split('\n').map((l) => l.split(' ')).filter((p) => p.length === 3 && 'tTwW'.includes(p[1]))
  const syms = nm.map((p) => [BigInt('0x' + p[0]), p[2]]).sort((a, b) => (a[0] < b[0] ? -1 : 1))
  const anchor = syms.find((s) => s[1] === 'scr_collect_cycles')[0]
  const name = (off) => { const a = anchor + off; let lo = 0, hi = syms.length; while (lo < hi) { const m = (lo + hi) >> 1; if (syms[m][0] <= a) lo = m + 1; else hi = m } return lo ? syms[lo - 1][1] : String(a) }
  const kind = (key) => { const k = BigInt(key); if (k >= 0x18000000000n) return 'closure ' + name(k - 0x20000000000n); if (k >= 0x08000000000n) return 'dyn ' + (k - 0x10000000000n); return name(k) }
  const src = []
  const walk = (d) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else if (/\.(c|h|scrh)$/.test(f)) src.push(readFileSync(p, 'utf8')) } }
  walk(dirname(bin))
  const where = (label) => {
    const n = label.replace('closure ', '')
    for (const text of src) {
      const m = new RegExp(`^[^\\n;]*\\b${n.replace(/[$.]/g, '\\$&')}\\([^;{]*\\)\\s*\\{`, 'm').exec(text)
      if (!m) continue
      if (/^sc_r?trace_/.test(n)) {
        const t = /struct (\w+) \*\w+ = /.exec(text.slice(m.index, m.index + 600))
        for (const t2 of src) { const d = t && new RegExp(`struct ${t[1]} \\{[^}]*\\}`).exec(t2); if (d) return d[0].replace(/\s+/g, ' ').slice(0, 300) }
        return text.slice(m.index, m.index + 300).replace(/\s+/g, ' ')
      }
      const line = text.slice(m.index, text.indexOf('\n', m.index))
      const code = new RegExp(`&${n.replace(/[$.]/g, '\\$&').replace(/\\\$b$/, '')}, ("(?:[^"\\\\]|\\\\.){0,140})`).exec(src.join('\n'))
      return `${/\/\* [^*]*tree\/([^*]*) \*\//.exec(line)?.[1] ?? '?'} ${code ? code[1] : ''}`
    }
    return '?'
  }
  const passes = end.passes - begin.passes, all = end.all - begin.all
  console.log(`CYC window: passes=${passes} msgs=${msgs} passes/msg=${(passes / msgs).toFixed(2)} roots/pass=${((end.roots - begin.roots) / passes).toFixed(0)} nodes-visited/pass=${(all / passes).toFixed(0)} nodes/msg=${(all / msgs).toFixed(0)} sources=${src.length}`)
  const rows = Object.keys(end.v).map((k) => [k, end.v[k] - (begin.v[k] ?? 0)]).filter((x) => x[1] > 0).sort((a, b) => b[1] - a[1])
  console.log(`CYC named ${rows.reduce((s, x) => s + x[1], 0)} of ${all} visits in ${rows.length} kinds`)
  const edges = Object.keys(end.e).map((k) => [k, end.e[k] - (begin.e[k] ?? 0)]).filter((x) => x[1] > 0).sort((a, b) => b[1] - a[1])
  for (const [k, n] of edges.slice(0, 60)) { const [a, b] = k.split(' '); console.log(`CYCEDGEW ${(n / passes).toFixed(1)}/pass ${kind(a)} -> ${kind(b)}`) }
  for (const [k, n] of rows.slice(0, 40)) { const label = kind(k); console.log(`CYCKINDW ${(n / passes).toFixed(1)}/pass ${(100 * n / all).toFixed(1)}% ${label} :: ${label.startsWith('dyn ') ? '' : where(label)}`) }
}
