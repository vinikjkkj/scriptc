// hold.mjs (LAB): called by rest/arm.mts before it shuts the app down: idle points, then sends one at a time, then a minute of sends at four gaps.
import { writeFileSync } from 'node:fs'
import { point, cpu } from './procstat.mjs'
export async function hold({ pid, exe, send, drainLines, file }) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const r = { arm: process.env.RR_ARM, points: {}, cpu: {}, lat: [], drains: {} }
  let mark = drainLines.length
  const drained = (name) => {
    const l = drainLines.slice(mark); mark = drainLines.length
    if (l.length) r.drains[name] = { n: l.length, us: Math.max(...l.map((x) => x[2])), blocks: l.reduce((a, x) => a + x[0] + x[1], 0) }
  }
  const timed = async (name, f) => {
    const a = cpu(pid), t = Date.now()
    await f()
    const b = cpu(pid)
    r.cpu[name] = { tick: b.tick - a.tick, sched: b.sched - a.sched, wall: Date.now() - t }
    drained(name)
  }
  await sleep(5000); r.points.p5 = point(pid, exe)
  await timed('idle_90s', () => sleep(85000)); r.points.p6 = point(pid, exe)
  await timed('f60', async () => {
    for (let i = 0; i < 60; i++) { const t = performance.now(); await send(i); r.lat.push(Math.round((performance.now() - t) * 100) / 100) }
  })
  for (const gap of [100, 500, 1000, 5000]) await timed(`t${gap}`, async () => {
    const end = Date.now() + 60000
    let n = 0
    while (Date.now() < end) { await send(n++); await sleep(gap) }
    console.log(`sent ${n} at ${gap} [${r.arm}]`)
  })
  writeFileSync(file, JSON.stringify(r))
}
