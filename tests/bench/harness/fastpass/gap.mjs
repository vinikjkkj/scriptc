// LAB ONLY (slice buildgap): profile of the stretch between the end of code emission and the start of clang, its GC, a planted busy
// loop as positive control, then exit before clang. Nothing of the compiler is changed.
import { writeSync, writeFileSync } from 'node:fs'
import { Session } from 'node:inspector'
const out = (s) => writeSync(1, s + '\n')
const t0 = Date.now()
const PLANT = Number(process.env.GAP_PLANT_MS || 0)
let session, at
const post = (method, params) => { let r, e; session.post(method, params, (err, v) => { e = err; r = v }); if (e) throw e; return r }
function labPlantedBusyLoop(ms) { const t = performance.now(); let x = 0; while (performance.now() - t < ms) for (let i = 0; i < 1e5; i++) x = (x + i) | 0; return x }
const mark = () => { const u = process.cpuUsage(); const m = process.memoryUsage(); return { wall: Date.now() - t0, cpu: (u.user + u.system) / 1000, user: u.user / 1000, sys: u.system / 1000, heap: m.heapUsed / 1e6, rss: m.rss / 1e6 } }
const line = (n, ms, m) => out(`GAPMARK ${n} ms=${Math.round(ms)} wall=${m.wall} cpu=${Math.round(m.cpu)} user=${Math.round(m.user)} sys=${Math.round(m.sys)} heap_mb=${Math.round(m.heap)} rss_mb=${Math.round(m.rss)}`)
globalThis.__scrPhaseTap = (n, ms) => {
  line(n, ms, mark())
  if (n === 'emit.c' || n === 'emit.llvm') {
    at = mark()
    if (process.env.GAP_PROFILE === '1') { session = new Session(); session.connect(); post('Profiler.enable'); post('Profiler.setSamplingInterval', { interval: 1000 }); post('Profiler.start') }
    line('profiler-started', 0, mark())
    out('GAPGC-WINDOW-OPEN')
    if (PLANT) labPlantedBusyLoop(PLANT)
  }
  if (/^cc\.(nocache|miss|hit|objonly)$/.test(n)) {
    out('GAPGC-WINDOW-CLOSE')
    const end = mark()
    out(`GAPSTRETCH wall_ms=${end.wall - at.wall} cpu_ms=${Math.round(end.cpu - at.cpu)} user_ms=${Math.round(end.user - at.user)} sys_ms=${Math.round(end.sys - at.sys)} planted_ms=${PLANT}`)
    if (session) writeFileSync(process.env.GAP_OUT, JSON.stringify(post('Profiler.stop').profile))
    process.exit(0)
  }
}
