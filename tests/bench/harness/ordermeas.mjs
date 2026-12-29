// LAB (ram10): what plain | ordered | plain2 | node is measured by, shared by rest-pace.mts and order.mjs
import { spawn } from 'node:child_process'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { basename } from 'node:path'
import { smapsAt } from './smapsat.mjs'
export const ARMS = ['plain', 'ordered', 'plain2', 'node']
export const rotated = (rep) => ARMS.map((_, i) => ARMS[(i + rep - 1) % ARMS.length])
export function sample(pid) {
  let ns = 0
  for (const t of readdirSync(`/proc/${pid}/task`)) { try { ns += Number(readFileSync(`/proc/${pid}/task/${t}/schedstat`, 'utf8').split(' ')[0]) } catch {} }
  const f = readFileSync(`/proc/${pid}/stat`, 'utf8'); const a = f.slice(f.lastIndexOf(')') + 2).split(' ')
  const s = readFileSync(`/proc/${pid}/status`, 'utf8')
  return { sched: ns / 1e6, minflt: Number(a[7]), majflt: Number(a[9]), rss: Number(/^VmRSS:\s+(\d+)/m.exec(s)[1]), hwm: Number(/^VmHWM:\s+(\d+)/m.exec(s)[1]) }
}
export function map(pid, exe) {
  try { return Object.fromEntries(smapsAt(pid, basename(exe)).split(' ').map((x) => x.split('=')).map(([k, v]) => [k, Number(v)])) } catch { return null }
}
const BPF = `kprobe:handle_mm_fault /pid == $1/ { $v = (struct vm_area_struct *)arg0; $f = $v->vm_file; $fl = $v->vm_flags; $n = $f == 0 ? "anon" : str($f->f_path.dentry->d_name.name); @n[$n, $fl & 4, $fl & 2] = count(); }
BEGIN { printf("@@BPF begin\\n"); }
interval:s:SECS { exit(); }
`
/* faults of one process by class for `secs` seconds; begun() is called when the probes are attached */
export function faults(pid, exe, dir, secs, begun) {
  writeFileSync(`${dir}/f.bt`, BPF.replace('SECS', String(secs)))
  return new Promise((res) => {
    let out = ''
    const p = spawn('sudo', ['bpftrace', `${dir}/f.bt`, String(pid)], { stdio: ['ignore', 'pipe', 'inherit'] })
    p.stdout.on('data', (d) => { out += d; if (begun && out.includes('@@BPF begin')) { begun(); begun = null } })
    p.on('exit', () => {
      const cls = {}
      for (const m of out.matchAll(/^@n\[(.*), (\d+), (\d+)\]: (\d+)$/gm)) {
        const k = m[1] === 'anon' ? 'anon_heap' : m[1] === basename(exe) ? (m[2] !== '0' ? 'exe_code' : m[3] !== '0' ? 'exe_data' : 'exe_rodata') : 'libs'
        cls[k] = (cls[k] ?? 0) + Number(m[4])
      }
      res(cls)
    })
  })
}
export const drop = (line) => { const m = /^\[textdrop\] drop #\d+ .* exeTextKiB (\d+)->(\d+)/.exec(line); return m ? Number(m[1]) : null }
const med = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null }
const cols = ['total', 'heap_brk', 'exe_rodata', 'exe_code', 'anon_mmap', 'libs', 'exe_data', 'stack']
const row = (maps) => cols.map((c) => `${c}=${med(maps.filter(Boolean).map((m) => m[c] ?? 0))}`).join(' ')
export function report(tag, r) {
  if (r.bpf !== undefined) {
    const per = (v) => (v / (r.msgs || 1)).toFixed(1)
    console.log(`FAULTS ${tag}: msgs=${r.msgs} per-msg ${Object.entries(r.bpf).map(([k, v]) => `${k}=${per(v)}`).join(' ')} total=${per(Object.values(r.bpf).reduce((a, b) => a + b, 0))}`)
    console.log(`DROPS ${tag}: msgs=${r.msgs} code-drops=${r.drops.length} per-msg=${(r.drops.length / (r.msgs || 1)).toFixed(2)} present-KiB median=${med(r.drops)} min=${r.drops.length ? Math.min(...r.drops) : '-'} max=${r.drops.length ? Math.max(...r.drops) : '-'}`)
    return
  }
  console.log(`CELL ${tag}: msgs=${r.msgs} cpu-ms-per-msg=${(r.sched / r.msgs).toFixed(3)} minflt-per-msg=${(r.minflt / r.msgs).toFixed(1)} majflt=${r.majflt} peak-kB=${r.peak}`)
  console.log(`TRAFFIC ${tag}: samples=${r.traffic.length} ${row(r.traffic)}`)
  console.log(`SILENT10 ${tag}: ${r.silent ? row([r.silent]) : '-'}`)
}
