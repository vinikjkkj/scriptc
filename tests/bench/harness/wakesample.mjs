// wakesample.mjs (LAB): one window of a live process. RSS and cgroup memory.current sampled every 100 ms (time-weighted by being evenly spaced), plus faults and CPU
// ticks of all threads. LAB_CG names the cgroup directory the process was moved into.
import { readdirSync, readFileSync } from 'node:fs'
/** CPU time of every live thread, microseconds (schedstat counts nanoseconds; stat only 10 ms ticks). */
const cpuUs = (pid) => { let t = 0; try { for (const k of readdirSync(`/proc/${pid}/task`)) t += Number(read(`/proc/${pid}/task/${k}/schedstat`).split(' ')[0]) || 0 } catch {} return Math.round(t / 1000) }
const read = (f) => { try { return readFileSync(f, 'utf8') } catch { return '' } }
const stat = (pid) => { const f = read(`/proc/${pid}/stat`).split(') ').pop().split(' '); return { minflt: Number(f[7]), majflt: Number(f[9]), ticks: Number(f[11]) + Number(f[12]) } }
export function sample(pid) {
  const cg = process.env.LAB_CG
  const rss = [], cur = [], file = [], inact = [], act = [], work = []
  const s0 = stat(pid), t0 = Date.now(), c0 = cpuUs(pid)
  const anon = [], mapped = []
  const tick = () => {
    const m = /VmRSS:\s+(\d+)/.exec(read(`/proc/${pid}/status`))
    if (m) rss.push(Number(m[1]))
    const c = read(`${cg}/memory.current`)
    if (c) cur.push(Number(c) / 1024)
    const st = read(`${cg}/memory.stat`)
    const kb = (k) => { const x = new RegExp(`^${k} (\\d+)`, 'm').exec(st); return x ? Number(x[1]) / 1024 : null }
    if (kb('anon') !== null) { anon.push(kb('anon')); mapped.push(kb('file_mapped')) }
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
    const s1 = stat(pid), c1 = cpuUs(pid)
    const avg = (a) => (a.length ? Math.round(a.reduce((x, y) => x + y, 0) / a.length) : -1)
    const q = (a, p) => (a.length ? Math.round([...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(p * a.length))]) : -1)
    return `ms=${Date.now() - t0} n=${rss.length} rss_avg=${avg(rss)} rss_p10=${q(rss, 0.1)} rss_p50=${q(rss, 0.5)} rss_max=${q(rss, 1)} cg_avg=${avg(cur)} cg_file_avg=${avg(file)} cg_inactive_file_avg=${avg(inact)} cg_active_file_avg=${avg(act)} cg_working_avg=${avg(work)} cg_working_last=${q(work.slice(-10), 0.5)} minflt=${s1.minflt - s0.minflt} majflt=${s1.majflt - s0.majflt} cpu_us=${c1 - c0} cg_anon_avg=${avg(anon)} cg_mapped_avg=${avg(mapped)} cpu_ms=${(s1.ticks - s0.ticks) * 10}`
  }
}

/** memory.current and memory.stat of the cgroup, and the process RSS, once (kB). */
export function cgSnap(pid) {
  const cg = process.env.LAB_CG
  const st = read(`${cg}/memory.stat`)
  const kb = (k) => { const x = new RegExp(`^${k} (\\d+)`, 'm').exec(st); return x ? Math.round(Number(x[1]) / 1024) : -1 }
  const cur = read(`${cg}/memory.current`)
  const rss = /VmRSS:\s+(\d+)/.exec(read(`/proc/${pid}/status`))
  return `rss=${rss ? rss[1] : -1} current=${cur ? Math.round(Number(cur) / 1024) : -1} file=${kb('file')} file_mapped=${kb('file_mapped')} anon=${kb('anon')} inactive_file=${kb('inactive_file')}`
}
