// the resident pages of a process by class, from /proc/<pid>/smaps (LAB)
import { readFileSync } from 'node:fs'
export function smapsAt(pid, exe) {
  const t = readFileSync(`/proc/${pid}/smaps`, 'utf8').split('\n')
  const cls = {}; let cur = 'anon'
  for (const l of t) {
    const h = l.match(/^[0-9a-f]+-[0-9a-f]+ (\S+) \S+ \S+ \S+\s*(.*)$/)
    if (h) { const [, perm, path] = h
      cur = path === '[heap]' ? 'heap_brk' : path.startsWith('[stack') ? 'stack' : path === '' || path.startsWith('[') ? 'anon_mmap'
        : path.endsWith(exe) ? (perm[2] === 'x' ? 'exe_code' : perm[1] === 'w' ? 'exe_data' : 'exe_rodata') : 'libs'
      continue }
    const r = l.match(/^Rss:\s+(\d+)/); if (r) cls[cur] = (cls[cur] ?? 0) + Number(r[1])
  }
  cls.total = Object.values(cls).reduce((a, b) => a + b, 0)
  return Object.entries(cls).map(([k, v]) => `${k}=${v}`).join(' ')
}
