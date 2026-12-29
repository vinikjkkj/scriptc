// LAB ONLY (lab/fastpass-rig): phase lines, a planted busy loop (positive control of the profile), optional stop after validation.
import { writeSync } from 'node:fs'
const out = (s) => writeSync(2, s + '\n')
function labPlantedBusyLoop(ms) { const t = performance.now(); let x = 0; while (performance.now() - t < ms) for (let i = 0; i < 1e5; i++) x = (x + i) | 0; return x }
if (process.env.RP_BUSY_MS) labPlantedBusyLoop(Number(process.env.RP_BUSY_MS))
const t0 = Date.now()
globalThis.__scrPhaseTap = (n, ms) => {
  const u = process.cpuUsage()
  out(`RPPHASE ${n} ms=${Math.round(ms)} wall_since_start=${Date.now() - t0} node_cpu_ms=${Math.round((u.user + u.system) / 1000)} heap_mb=${Math.round(process.memoryUsage().heapUsed / 1e6)}`)
  if (n === 'fe.validate' && process.env.FEONLY === '1') { globalThis.__fpReport?.(); process.exit(0) }
}
