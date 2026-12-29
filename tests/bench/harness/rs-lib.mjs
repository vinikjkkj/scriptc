// LAB (agentreq): one read of a process from outside it: CPU of every live thread (ns), resident and peak (kB), wall, age
import { readFileSync, readdirSync } from 'node:fs'
export const POINTS = [100, 500, 1000, 2000, 5000, 20000, 100000]
export function read(pid) {
  let ns = 0, threads = 0
  for (const t of readdirSync(`/proc/${pid}/task`)) { try { ns += Number(readFileSync(`/proc/${pid}/task/${t}/schedstat`, 'utf8').split(' ')[0]); threads++ } catch {} }
  const f = readFileSync(`/proc/${pid}/stat`, 'utf8'), a = f.slice(f.lastIndexOf(')') + 2).split(' ')
  const s = readFileSync(`/proc/${pid}/status`, 'utf8')
  const kb = (k) => Number(new RegExp(`^${k}:\\s+(\\d+)`, 'm').exec(s)?.[1] ?? 0)
  const up = Number(readFileSync('/proc/uptime', 'utf8').split(' ')[0])
  return { cpu: ns / 1e6, ticks: (Number(a[11]) + Number(a[12])) * 10, rss: kb('VmRSS'), hwm: kb('VmHWM'), wall: Number(process.hrtime.bigint()) / 1e6, age: (up - Number(a[19]) / 100) * 1000, threads }
}
