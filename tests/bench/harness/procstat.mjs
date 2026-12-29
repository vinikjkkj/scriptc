// reads of a live process from /proc (LAB)
import { readFileSync, readdirSync } from 'node:fs'
import { basename } from 'node:path'
import { smapsAt } from './smapsat.mjs'
export function point(pid, exe) {
  const s = readFileSync(`/proc/${pid}/status`, 'utf8')
  const kb = (k) => Number(s.match(new RegExp(`^${k}:\\s+(\\d+)`, 'm'))?.[1] ?? 0)
  return { rss: kb('VmRSS'), hwm: kb('VmHWM'), maps: smapsAt(pid, basename(exe)) }
}
// cpu of the whole process in ms: ticks (exited threads included) and schedstat (live threads, ns resolution)
export function cpu(pid) {
  const f = readFileSync(`/proc/${pid}/stat`, 'utf8'); const a = f.slice(f.lastIndexOf(')') + 2).split(' ')
  let ns = 0
  for (const t of readdirSync(`/proc/${pid}/task`)) { try { ns += Number(readFileSync(`/proc/${pid}/task/${t}/schedstat`, 'utf8').split(' ')[0]) } catch {} }
  return { tick: (Number(a[11]) + Number(a[12])) * 10, sched: ns / 1e6, flt: Number(a[7]) }
}
export const quant = (xs, q) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))] : null }
export const med = (xs) => quant(xs.filter((x) => x != null), 0.5)
export function table(runs) {
  const arms = [...new Set(runs.map((r) => r.arm))]
  const row = (name, f) => `| ${name} | ${arms.map((a) => { const v = runs.filter((r) => r.arm === a).map(f).filter((x) => x != null); return v.length ? `${med(v)} (${v.join(' / ')})` : '-' }).join(' | ')} |`
  const out = [`| figure | ${arms.join(' | ')} |`, `|---|${arms.map(() => '---|').join('')}`]
  for (const p of ['p1', 'p4', 'p5', 'p6']) out.push(row(`RSS kB ${p}`, (r) => r.points[p]?.rss))
  out.push(row('VmHWM kB', (r) => Math.max(0, ...Object.values(r.points).map((p) => p.hwm)) || null))
  for (const n of [...new Set(runs.flatMap((r) => Object.keys(r.avg ?? {})))]) out.push(row(`RSS kB time-average ${n}`, (r) => r.avg?.[n]))
  const names = [...new Set(runs.flatMap((r) => Object.keys(r.cpu)))]
  for (const n of names) out.push(row(`CPU ms ${n} (sched)`, (r) => r.cpu[n] && Math.round(r.cpu[n].sched)), row(`CPU ms ${n} (tick)`, (r) => r.cpu[n]?.tick), row(`wall ms ${n}`, (r) => r.cpu[n] && Math.round(r.cpu[n].wall)), row(`faults ${n}`, (r) => r.cpu[n]?.flt))
  for (const [n, q] of [['f60 latency ms p50', 0.5], ['f60 latency ms p95', 0.95], ['f60 latency ms first', -1]]) out.push(row(n, (r) => r.lat.length ? (q < 0 ? r.lat[0] : quant(r.lat, q)) : null))
  for (const n of [...new Set(runs.flatMap((r) => Object.keys(r.drains)))]) out.push(row(`drains in ${n}`, (r) => r.drains[n]?.n ?? 0), row(`drain us max ${n}`, (r) => r.drains[n]?.us ?? null), row(`drained blocks ${n}`, (r) => r.drains[n]?.blocks ?? null))
  for (const n of [...new Set(runs.flatMap((r) => Object.keys(r.trims ?? {})))]) out.push(row(`trims in ${n}`, (r) => r.trims?.[n]?.n ?? 0), row(`trim us total ${n}`, (r) => r.trims?.[n]?.us ?? 0), row(`trim released KiB ${n}`, (r) => r.trims?.[n]?.kb ?? 0))
  return out.join('\n')
}
