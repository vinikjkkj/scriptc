// wakesample.mjs (LAB): one window of a live process. RSS and cgroup memory.current sampled every 100 ms (time-weighted by being evenly spaced), plus faults and CPU
// ticks of all threads. LAB_CG names the cgroup directory the process was moved into.
import { readFileSync } from 'node:fs'
const read = (f) => { try { return readFileSync(f, 'utf8') } catch { return '' } }
const stat = (pid) => { const f = read(`/proc/${pid}/stat`).split(') ').pop().split(' '); return { minflt: Number(f[7]), majflt: Number(f[9]), ticks: Number(f[11]) + Number(f[12]) } }
export function sample(pid) {
  const cg = process.env.LAB_CG
  const rss = [], cur = [], file = [], inact = [], act = [], work = []
  const s0 = stat(pid), t0 = Date.now()
  const tick = () => {
    const m = /VmRSS:\s+(\d+)/.exec(read(`/proc/${pid}/status`))
    if (m) rss.push(Number(m[1]))
    const c = read(`${cg}/memory.current`)
    if (c) cur.push(Number(c) / 1024)
    const st = read(`${cg}/memory.stat`)
    const kb = (k) => { const x = new RegExp(`^${k} (\\d+)`, 'm').exec(st); return x ? Number(x[1]) / 1024 : null }
    if (kb('file') !== null) {
      file.push(kb('file'))
      inact.push(kb('inactive_file'))
      act.push(kb('active_file'))
      if (c) work.push(Number(c) / 1024 - kb('inactive_file'))
    }
  }
  tick()
  const timer = setInterval(tick, 100)
  return () => {
    clearInterval(timer)
    const s1 = stat(pid)
    const avg = (a) => (a.length ? Math.round(a.reduce((x, y) => x + y, 0) / a.length) : -1)
    const q = (a, p) => (a.length ? Math.round([...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(p * a.length))]) : -1)
    return `ms=${Date.now() - t0} n=${rss.length} rss_avg=${avg(rss)} rss_p10=${q(rss, 0.1)} rss_p50=${q(rss, 0.5)} rss_max=${q(rss, 1)} cg_avg=${avg(cur)} cg_file_avg=${avg(file)} cg_inactive_file_avg=${avg(inact)} cg_active_file_avg=${avg(act)} cg_working_avg=${avg(work)} cg_working_last=${q(work.slice(-10), 0.5)} minflt=${s1.minflt - s0.minflt} majflt=${s1.majflt - s0.majflt} cpu_ms=${(s1.ticks - s0.ticks) * 10}`
  }
}
