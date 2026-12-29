// LAB (agentreq): the [stretch] lines of the counting runtime, cut to a window on the same monotonic clock
export const mono = () => Number(process.hrtime.bigint()) / 1e6
export function collector() {
  const all = []
  return {
    line(l) {
      if (!l.startsWith('[stretch] ')) return false
      const o = {}
      for (const kv of l.slice(10).trim().split(' ')) { const [k, v] = kv.split('='); o[k] = Number(v) }
      all.push(o)
      return true
    },
    // one S line per stretch that overlaps the window, and one W line for the cell
    report(tag, from, to) {
      const hit = all.filter((s) => s.end >= from && s.start <= to)
      for (const s of hit) console.log(`S ${tag} wall300=${s.wall300} cpu300=${s.cpu300} maxShare=${s.maxShare} wall=${s.wall} cpu=${s.cpu} cpuNext=${s.cpuNext} wakes=${s.wakes} bytes=${s.bytes}`)
      console.log(`W ${tag} stretches=${hit.length} windowMs=${(to - from).toFixed(0)} linesAll=${all.length}`)
    }
  }
}
