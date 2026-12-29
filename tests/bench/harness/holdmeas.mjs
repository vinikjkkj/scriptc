// LAB: what the text-hold measurement adds to ordermeas: the resident pages of the program's code by tier of its order file.
import { readFileSync, writeFileSync, openSync, readSync, closeSync } from 'node:fs'
import { spawn, spawnSync } from 'node:child_process'
import { basename } from 'node:path'
let cache = new Map()
function symbolsOf(exe, orderFile) {
  const key = `${exe} ${orderFile}`
  if (cache.has(key)) return cache.get(key)
  const top = new Set(), ranked = new Set()
  let tiers = 0
  for (const l of readFileSync(orderFile, 'utf8').split('\n')) {
    if (l.startsWith('# tier:')) { tiers++; continue }
    if (l === '' || l.startsWith('#')) continue
    ranked.add(l)
    if (tiers === 1) top.add(l)
  }
  const nm = spawnSync('nm', ['-n', '--defined-only', exe], { encoding: 'utf8', maxBuffer: 1 << 28 })
  const syms = (nm.stdout || '').split('\n').map((l) => l.split(' ')).filter((a) => /^[tTwW]$/.test(a[1])).map((a) => [Number('0x' + a[0]), a[2]])
  const found = syms.filter((s) => top.has(s[1])).length
  if (tiers < 1 || top.size === 0 || found === 0) throw new Error(`tiers: unusable (tier headers=${tiers} top=${top.size} symbols=${syms.length} top found=${found}, nm rc ${nm.status})`)
  console.log(`ORDERTIERS ${basename(exe)}: tiers=${tiers} top=${top.size} ranked=${ranked.size} symbols=${syms.length} top-found=${found}`)
  const h = Buffer.alloc(18); const fd = openSync(exe, 'r'); readSync(fd, h, 0, 18, 0); closeSync(fd)
  const v = { syms, top, ranked, pie: h.readUInt16LE(16) === 3 }
  cache.set(key, v)
  return v
}
/* kB of resident code pages: with a top-tier function on the page, with a lower ranked one only, with none */
export function textTiers(pid, exe, orderFile) {
  try {
    const t = symbolsOf(exe, orderFile)
    const maps = readFileSync(`/proc/${pid}/maps`, 'utf8').split('\n').map((l) => l.split(/\s+/)).filter((a) => a[5] && a[5].endsWith('/' + basename(exe)))
    const base = t.pie ? Number('0x' + maps.find((a) => a[2] === '00000000')[0].split('-')[0]) : 0
    const out = { total: 0, top: 0, lower: 0, cold: 0 }
    const fd = openSync(`/proc/${pid}/pagemap`, 'r')
    for (const m of maps) {
      if (!m[1].includes('x')) continue
      const [lo, hi] = m[0].split('-').map((x) => Number('0x' + x))
      const b = Buffer.alloc(((hi - lo) / 4096) * 8)
      readSync(fd, b, 0, b.length, (lo / 4096) * 8)
      for (let i = 0; i * 8 < b.length; i++) {
        if ((b[i * 8 + 7] & 0x80) === 0) continue
        const from = lo + i * 4096 - base, to = from + 4096
        let l = 0, r = t.syms.length - 1
        while (l < r) { const mid = (l + r + 1) >> 1; if (t.syms[mid][0] <= from) l = mid; else r = mid - 1 }
        let cls = 'cold'
        for (let k = l; k < t.syms.length && t.syms[k][0] < to; k++) {
          if (t.top.has(t.syms[k][1])) { cls = 'top'; break }
          if (t.ranked.has(t.syms[k][1])) cls = 'lower'
        }
        out[cls] += 4; out.total += 4
      }
    }
    closeSync(fd)
    return out
  } catch (e) { console.log(`TIERS failed: ${e}`); process.exitCode = 1; return null }
}
const med = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : 0 }
export const tierRow = (rows) => ['total', 'top', 'lower', 'cold'].map((c) => `${c}=${med(rows.filter(Boolean).map((r) => r[c]))}`).join(' ')

/* LAB (leanmsg): the address ranges of the top tier, for the shim. The order file's tier is not one run in the binary, so every run of
 * top-tier functions is taken, runs closer than `gap` joined, and the gap grown until there are at most 64. */
export function topRange(exe, orderFile) {
  const t = symbolsOf(exe, orderFile)
  const runs = []
  let topBytes = 0
  t.syms.forEach((s, i) => {
    if (!t.top.has(s[1])) return
    const from = s[0], to = i + 1 < t.syms.length ? t.syms[i + 1][0] : from + 4096
    topBytes += to - from
    const last = runs[runs.length - 1]
    if (last && from - last[1] <= 4096) last[1] = Math.max(last[1], to)
    else runs.push([from, to])
  })
  let merged = runs, gap = 4096
  while (merged.length > 64) {
    gap *= 2
    merged = []
    for (const [from, to] of runs) {
      const last = merged[merged.length - 1]
      if (last && from - last[1] <= gap) last[1] = Math.max(last[1], to)
      else merged.push([from, to])
    }
  }
  const held = merged.reduce((s, [a, b]) => s + (b - a), 0)
  const big = [...merged].sort((a, b) => b[1] - b[0] - (a[1] - a[0])).slice(0, 5)
  console.log(`TOPRANGE ${basename(exe)}: runs=${runs.length} joined=${merged.length} gap=${gap} held-KiB=${(held / 1024) | 0} top-KiB=${(topBytes / 1024) | 0} largest-KiB=${big.map(([a, b]) => ((b - a) / 1024) | 0).join(',')}`)
  for (const l of readFileSync(orderFile, 'utf8').split('\n').filter((x) => x.startsWith('# tier:'))) console.log(`TOPRANGE header: ${l}`)
  if (merged.length === 0 || held > 2 * topBytes + 1024 * 1024) throw new Error('the ranges hold far more than the top tier')
  return { SHIM_EXE: exe, SHIM_RANGES: merged.map(([a, b]) => `${a.toString(16)}-${b.toString(16)}`).join(',') }
}
/* What the kernel sees of the drops: DONTNEED calls, the time inside them, file pages that left resident memory during them, how many calls
 * reach the end of the code (one a drop) and the start of the read-only data, and the program's faults by class. */
const MADV = `tracepoint:syscalls:sys_enter_madvise /pid == $1 && args->behavior == 4/ { @in[tid] = nsecs; @calls = count(); if (args->start <= CODEEND && args->start + args->len_in > CODEEND) { @codedrops = count(); } if (args->start <= RODATA && args->start + args->len_in > RODATA) { @rodrops = count(); } }
tracepoint:syscalls:sys_exit_madvise /@in[tid]/ { @ns = sum(nsecs - @in[tid]); delete(@in[tid]); }
tracepoint:kmem:rss_stat /pid == $1 && args->member == 0/ { if (@in[tid] && @last > args->size) { @back = sum(@last - args->size); } @last = args->size; }
kprobe:handle_mm_fault /pid == $1/ { $v = (struct vm_area_struct *)arg0; $f = $v->vm_file; $fl = $v->vm_flags; $n = $f == 0 ? "anon" : str($f->f_path.dentry->d_name.name); @n[$n, $fl & 4, $fl & 2] = count(); }
BEGIN { printf("@@BPF begin\\n"); }
interval:s:SECS { exit(); }
`
export function trace(pid, exe, dir, secs, begun) {
  const maps = readFileSync(`/proc/${pid}/maps`, 'utf8').split('\n').map((l) => l.split(/\s+/)).filter((a) => a[5] && a[5].endsWith('/' + basename(exe)))
  const code = maps.find((a) => a[1].includes('x')), ro = maps.find((a) => a[1] === 'r--p' && a[2] !== '00000000') ?? maps.find((a) => a[1] === 'r--p')
  const end = BigInt('0x' + code[0].split('-')[1]) - 1n, rod = BigInt('0x' + ro[0].split('-')[0])
  writeFileSync(`${dir}/m.bt`, MADV.replaceAll('CODEEND', String(end)).replaceAll('RODATA', String(rod)).replace('SECS', String(secs)))
  return new Promise((res) => {
    let out = ''
    const p = spawn('sudo', ['bpftrace', `${dir}/m.bt`, String(pid)], { stdio: ['ignore', 'pipe', 'inherit'] })
    p.stdout.on('data', (d) => { out += d; if (begun && out.includes('@@BPF begin')) { begun(); begun = null } })
    p.on('exit', (rc) => {
      const get = (k) => Number(new RegExp(`^@${k}: (\\d+)$`, 'm').exec(out)?.[1] ?? 0)
      const cls = {}
      for (const m of out.matchAll(/^@n\[(.*), (\d+), (\d+)\]: (\d+)$/gm)) {
        const k = m[1] === 'anon' ? 'anon' : m[1] === basename(exe) ? (m[2] !== '0' ? 'exe_code' : m[3] !== '0' ? 'exe_data' : 'exe_rodata') : 'libs'
        cls[k] = (cls[k] ?? 0) + Number(m[4])
      }
      res({ rc, attached: out.includes('@@BPF begin'), calls: get('calls'), codedrops: get('codedrops'), rodrops: get('rodrops'), ns: get('ns'), back: get('back'), cls })
    })
  })
}
export function countLine(tag, c, msgs) {
  if (!c.attached || msgs <= 0 || c.calls === 0) { console.log(`COUNT-FAIL ${tag}: rc=${c.rc} attached=${c.attached} msgs=${msgs} calls=${c.calls}`); process.exitCode = 1; return }
  const per = (v) => (v / msgs).toFixed(2)
  console.log(`COUNT ${tag}: msgs=${msgs} calls-per-msg=${per(c.calls)} code-drops-per-msg=${per(c.codedrops)} ro-drops-per-msg=${per(c.rodrops)} madvise-us-per-msg=${per(c.ns / 1000)} given-back-kB-per-msg=${per(c.back / 1024)} faults-per-msg ${Object.entries(c.cls).map(([k, v]) => `${k}=${per(v)}`).join(' ')}`)
}
