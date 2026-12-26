// LAB ONLY: phase timers, TypeScript-server CPU, a planted busy loop (positive control of the profile), and stop after lowering + validation.
import { readdirSync, readFileSync, writeSync } from 'node:fs'
const out = (s) => writeSync(2, s + '\n')
function labPlantedBusyLoop(ms) { const t = performance.now(); let x = 0; while (performance.now() - t < ms) for (let i = 0; i < 1e5; i++) x = (x + i) | 0; return x }
if (process.env.RP_BUSY_MS) labPlantedBusyLoop(Number(process.env.RP_BUSY_MS))
function childCpu() {
  let t = 0
  for (const p of readdirSync('/proc')) {
    if (!/^\d+$/.test(p)) continue
    try { const s = readFileSync(`/proc/${p}/stat`, 'utf8'); const f = s.slice(s.lastIndexOf(')') + 2).split(' '); if (Number(f[1]) === process.pid) t += (Number(f[11]) + Number(f[12])) * 10 } catch {}
  }
  return t
}
const t0 = Date.now()
globalThis.__scrPhaseTap = (n, ms) => {
  if (!n.startsWith('fe.')) return
  const u = process.cpuUsage()
  out(`RPPHASE ${n} ms=${Math.round(ms)} wall_since_start=${Date.now() - t0} node_cpu_ms=${Math.round((u.user + u.system) / 1000)} child_cpu_ms=${childCpu()} heap_mb=${Math.round(process.memoryUsage().heapUsed / 1e6)}`)
  if (n === 'fe.validate') process.exit(0)
}
