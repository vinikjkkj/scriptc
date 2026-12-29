// perfwin.mjs (LAB): perf one window of one process. Two records on one clock: task-clock with call chains (where the CPU goes) and
// page faults + context switches with the faulting address (what faults, how many wakes). The maps of the process are kept beside them.
import { spawn, spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
export function perfStart(out, tag, pid, isNode) {
  const maps = (when) => { try { writeFileSync(`${out}/maps-${tag}-${when}.txt`, readFileSync(`/proc/${pid}/maps`, 'utf8')) } catch {} }
  maps('begin')
  const rec = (name, args) => spawn('perf', ['record', '-k', 'CLOCK_MONOTONIC', ...args, '-o', `${out}/${name}-${tag}.data`, '-p', String(pid)], { stdio: 'inherit' })
  const procs = [
    rec('perf', ['-e', 'task-clock', '-c', '100000', '--call-graph', isNode ? 'fp' : 'dwarf']),
    rec('flt', ['-d', '-c', '1', '-e', 'minor-faults,major-faults,context-switches']),
  ]
  return { stop: () => { maps('end'); for (const p of procs) p.kill('SIGINT') }, /* our own children */ out, tag, procs }
}
export async function perfFinish(w) {
  for (const p of w.procs) if (p.exitCode === null && p.signalCode === null) await new Promise((res) => p.on('exit', res))
  const { out, tag } = w
  spawnSync('bash', ['-c', `perf script -i ${out}/perf-${tag}.data 2>/dev/null | gzip > ${out}/perf-${tag}.script.gz; perf script -i ${out}/flt-${tag}.data -F tid,time,event,addr,ip,sym,dso 2>/dev/null | gzip > ${out}/flt-${tag}.script.gz; rm ${out}/perf-${tag}.data ${out}/flt-${tag}.data`], { stdio: 'inherit' })
}
