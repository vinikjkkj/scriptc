// LAB (ram10): what plain | ordered | plain2 | node is measured by, shared by rest-pace.mts and order.mjs
import { spawn } from 'node:child_process'
import { readFileSync, readdirSync, writeFileSync, openSync, readSync, closeSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { basename } from 'node:path'
import { smapsAt } from './smapsat.mjs'
export const ARMS = ['plain', 'ordered', 'rec', 'plain2']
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
// the file offsets of the executable's mapped code pages (LAB): bit 63 of /proc/<pid>/pagemap
export function codePages(pid, exe) {
  const out = [], name = basename(exe), fd = openSync(`/proc/${pid}/pagemap`, 'r')
  for (const l of readFileSync(`/proc/${pid}/maps`, 'utf8').split('\n')) {
    const m = l.match(/^([0-9a-f]+)-([0-9a-f]+) ..x. ([0-9a-f]+) \S+ \S+\s+(.*)$/)
    if (!m || !m[4].endsWith(name)) continue
    const lo = parseInt(m[1], 16), n = (parseInt(m[2], 16) - lo) / 4096, buf = Buffer.alloc(n * 8)
    readSync(fd, buf, 0, n * 8, (lo / 4096) * 8)
    for (let i = 0; i < n; i++) if (buf[i * 8 + 7] & 0x80) out.push(parseInt(m[3], 16) + i * 4096)
  }
  closeSync(fd)
  return out
}
const BPF = `kprobe:handle_mm_fault /pid == $1/ { $v = (struct vm_area_struct *)arg0; $f = $v->vm_file; $fl = $v->vm_flags; $n = $f == 0 ? "anon" : str($f->f_path.dentry->d_name.name); @n[$n, $fl & 4, $fl & 2] = count(); if ($fl & 4) { @a[$n, arg1] = count(); } }
BEGIN { printf("@@BPF begin\\n"); }
interval:s:SECS { exit(); }
`
/* faults of one process by class for `secs` seconds; begun() is called when the probes are attached */
export function faults(pid, exe, dir, secs, begun) {
  writeFileSync(`${dir}/f.bt`, BPF.replace('SECS', String(secs)))
  return new Promise((res) => {
    let out = ''
    const base = loadBase(pid, exe)
    const p = spawn('sudo', ['env', 'BPFTRACE_MAX_MAP_KEYS=131072', 'BPFTRACE_MAP_KEYS_MAX=131072', 'bpftrace', `${dir}/f.bt`, String(pid)], { stdio: ['ignore', 'pipe', 'inherit'] })
    p.stdout.on('data', (d) => { out += d; if (begun && out.includes('@@BPF begin')) { begun(); begun = null } })
    p.on('exit', () => {
      const cls = {}
      for (const m of out.matchAll(/^@n\[(.*), (\d+), (\d+)\]: (\d+)$/gm)) {
        const k = m[1] === 'anon' ? 'anon_heap' : m[1] === basename(exe) ? (m[2] !== '0' ? 'exe_code' : m[3] !== '0' ? 'exe_data' : 'exe_rodata') : 'libs'
        cls[k] = (cls[k] ?? 0) + Number(m[4])
      }
      try { symbols(out, exe, base) } catch (e) { console.log(`FSYM failed ${e}`) }
      res(cls)
    })
  })
}
/* where the program's code faults land: the start of its mapping (0 for a fixed-address binary), then nm */
function loadBase(pid, exe) {
  try {
    const h = Buffer.alloc(18); const fd = openSync(exe, 'r'); readSync(fd, h, 0, 18, 0); closeSync(fd)
    if (h.readUInt16LE(16) !== 3) return 0
    const l = readFileSync(`/proc/${pid}/maps`, 'utf8').split('\n').find((x) => x.endsWith('/' + basename(exe)) && x.split(/\s+/)[2] === '00000000')
    return Number('0x' + l.split('-')[0])
  } catch { return null }
}
function symbols(out, exe, base) {
  const tag = `${basename(exe)} ${process.env.LAB_DIR} ${process.env.LAB_GAP} rep=${process.env.REP}`
  if (base === null) { console.log(`FSYM ${tag}: no load address`); return }
  const nm = spawnSync('nm', ['-n', '--defined-only', exe], { encoding: 'utf8', maxBuffer: 1 << 28 })
  const syms = (nm.stdout || '').split('\n').map((l) => l.split(' ')).filter((a) => /^[tTwW]$/.test(a[1])).map((a) => [Number('0x' + a[0]), a[2]])
  if (syms.length === 0) { console.log(`FSYM ${tag}: no symbols (nm rc ${nm.status})`); return }
  const by = {}; let total = 0
  for (const m of out.matchAll(/^@a\[(.*), (\d+)\]: (\d+)$/gm)) {
    if (m[1] !== basename(exe)) continue
    const v = Number(m[2]) - base
    let lo = 0, hi = syms.length - 1
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (syms[mid][0] <= v) lo = mid; else hi = mid - 1 }
    by[syms[lo][1]] = (by[syms[lo][1]] ?? 0) + Number(m[3]); total += Number(m[3])
  }
  console.log(`FSYM ${tag}: total=${total} functions=${Object.keys(by).length}`)
  for (const [k, n] of Object.entries(by).sort((a, b) => b[1] - a[1]).slice(0, 250)) console.log(`FSYMROW ${tag}: ${n} ${k}`)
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
