// kern.mjs (LAB): what one paced message costs in the kernel. An arm is <who>[-<tool>]: who = ours | node, tool = none (CPU, faults, switches from /proc),
// strace (counts, wake-ups, madvise, timers), perf (kernel CPU by kind from task-clock samples), trace (perf trace -s, a cross-check of call durations).
// Each window prints one line "KJSON {...}".
import { spawn, spawnSync } from 'node:child_process'
import { readFileSync, readdirSync, rmSync, createReadStream } from 'node:fs'
import { createInterface } from 'node:readline'

export const toolOf = (arm) => arm.split('-')[1] ?? 'none'
const PERIOD_NS = 50000

export function procSample(pid) {
  const f = readFileSync(`/proc/${pid}/stat`, 'utf8'); const a = f.slice(f.lastIndexOf(')') + 2).split(' ')
  let ns = 0, ctxv = 0, ctxn = 0, threads = 0
  for (const t of readdirSync(`/proc/${pid}/task`)) {
    try {
      ns += Number(readFileSync(`/proc/${pid}/task/${t}/schedstat`, 'utf8').split(' ')[0])
      const s = readFileSync(`/proc/${pid}/task/${t}/status`, 'utf8')
      ctxv += Number(s.match(/^voluntary_ctxt_switches:\s+(\d+)/m)[1]); ctxn += Number(s.match(/^nonvoluntary_ctxt_switches:\s+(\d+)/m)[1]); threads++
    } catch {}
  }
  return { at: Date.now(), cpu_ms: ns / 1e6, user_ms: Number(a[11]) * 10, sys_ms: Number(a[12]) * 10, minflt: Number(a[7]), majflt: Number(a[9]), ctxv, ctxn, threads }
}

export function begin(arm, pid, out, win) {
  const tool = toolOf(arm), file = `${out}/k-${arm}-${win}.dat`
  const t = { arm, win, tool, file, pid, child: null, a: procSample(pid) }
  const args = tool === 'strace' ? ['strace', ['-f', '-qq', '-tt', '-yy', '-s', '16', '-o', file, '-p', String(pid)]]
    : tool === 'perf' ? ['perf', ['record', '-q', '-e', 'task-clock', '-c', String(PERIOD_NS), '-g', '-o', file, '-p', String(pid)]]
    : tool === 'trace' ? ['perf', ['trace', '-e', 'read,recvfrom,readv,timerfd_create,timerfd_settime,close', '-o', file, '-p', String(pid)]] : null
  if (args) {
    t.child = spawn(args[0], args[1], { stdio: ['ignore', 'inherit', 'inherit'] })
    t.done = new Promise((r) => t.child.on('exit', r))
  }
  return t
}

export async function end(t) {
  try { t.b = procSample(t.pid) } catch {}
  if (t.child) { t.child.kill('SIGINT'); await t.done } // our own child
}

const target = (args) => {
  const m = args.match(/^\d+<(.*?)>(?=[,)]|$)/) ?? args.match(/^\d+<([^,]*)>/)
  if (!m) return ''
  const s = m[1]
  if (s.startsWith('TCP')) return /[:>]3306\b|:3306\]/.test(s) ? 'mysql' : /:5432\]|:5432\b/.test(s) ? 'postgres' : /:18800\b/.test(s) ? 'http-api' : 'tcp-server'
  if (s.includes('timerfd')) return 'timerfd'
  if (s.includes('eventfd')) return 'eventfd'
  if (s.includes('eventpoll')) return 'epoll'
  if (s.startsWith('pipe')) return 'pipe'
  if (s.startsWith('UNIX')) return 'unix'
  if (s.startsWith('/')) return 'file'
  return 'other'
}
const IO = new Set(['read', 'write', 'readv', 'writev', 'recvfrom', 'sendto', 'recvmsg', 'sendmsg', 'close', 'epoll_ctl', 'shutdown', 'setsockopt', 'getsockopt', 'ioctl', 'fcntl'])
const POLL = /^(epoll_wait|epoll_pwait|epoll_pwait2|poll|ppoll)$/

async function straceData(t) {
  // a wake is one return of a blocking epoll_wait: it "ran" when the thread made any call of its own before it blocked again
  const calls = {}, wake = { peek_empty: 0, peek_events: 0, events_ran: 0, events_empty: 0, timeout_ran: 0, timeout_empty: 0 }, wakeMain = { ...wake }, advice = {}, fail = {}
  const open = new Map(), turn = new Map(), seq = []
  let madviseBytes = 0, total = 0
  const IDLE = new Set(['wait4', 'getrusage', 'clock_gettime', 'poll', 'getpid', 'fstat', 'pread64', 'restart_syscall', 'futex'])
  const bump = (tid, k) => { wake[k]++; if (tid === t.pid) wakeMain[k]++ }
  const zeroOrBlock = (name, args) => (/^epoll_p?wait2?$/.test(name) ? (args.match(/\],?\s*\d+,\s*(-?\d+|\{[^}]*\}|NULL)/) ?? [])[1] : undefined)
  const enter = (tid, name, args) => {
    const z = zeroOrBlock(name, args)
    if (z === undefined || z === '0') return
    const p = turn.get(tid)
    if (p) { bump(tid, `${p.kind}_${p.work ? 'ran' : 'empty'}`); turn.delete(tid) }
  }
  const done = (tid, name, args, ret, line) => {
    total++
    const tg = IO.has(name) ? target(args) : ''
    const k = tg ? `${name}@${tg}` : name
    calls[k] = (calls[k] ?? 0) + 1
    if (ret < 0) fail[k] = (fail[k] ?? 0) + 1
    if (name === 'madvise') { const m = args.match(/^0x[0-9a-f]+,\s*(\d+),\s*(\w+)/); if (m) { madviseBytes += +m[1]; advice[m[2]] = (advice[m[2]] ?? 0) + 1 } }
    const z = zeroOrBlock(name, args)
    if (z === '0') bump(tid, ret > 0 ? 'peek_events' : 'peek_empty')
    else if (z !== undefined) turn.set(tid, { kind: ret > 0 ? 'events' : 'timeout', work: false })
    else if (!IDLE.has(name) && turn.has(tid)) turn.get(tid).work = true
    if (seq.length < 1600) seq.push(`${tid === t.pid ? 'M' : tid} ${line.slice(0, 150)}`)
  }
  for await (const line of createInterface({ input: createReadStream(t.file), crlfDelay: Infinity })) {
    let m = line.match(/^(\d+)\s+([\d:.]+)\s+(.*)$/)
    if (!m) continue
    const tid = +m[1], at = m[2]; let rest = m[3]
    if (rest.startsWith('<... ')) {
      const r = rest.match(/^<\.\.\. (\w+) resumed>\s?(.*)$/); const o = open.get(tid)
      if (!r || !o) continue
      open.delete(tid); rest = o + r[2]
      const e = rest.match(/^(\w+)\((.*)$/)
      if (e) enter(tid, e[1], e[2])
    } else {
      const e = rest.match(/^(\w+)\((.*)$/)
      if (e) enter(tid, e[1], e[2])
      if (rest.endsWith('<unfinished ...>')) { open.set(tid, rest.slice(0, -'<unfinished ...>'.length).trimEnd()); continue }
    }
    const full = rest
    m = rest.match(/^(\w+)\((.*)\)\s+=\s+(-?\d+|\?|0x[0-9a-f]+)/)
    if (m) done(tid, m[1], m[2], Number(m[3]), `${at} ${full}`)
  }
  return { total, calls, fail, wake, wakeMain, madviseBytes, advice, seq }
}

// every traced call with its duration (the tracepoint pair, so an upper bound) and result: microseconds summed by name, failures on their own
async function traceData(t) {
  const n = {}, us = {}; let lost = 0, unparsed = 0, open = 0
  for await (const line of createInterface({ input: createReadStream(t.file), crlfDelay: Infinity })) {
    if (/LOST/.test(line)) lost++
    const m = line.match(/\(\s*([\d.]+) ms\s*\):\s.*?\b(?:\.\.\. \[continued\]:\s*)?(\w+)\(.*\)\s*=\s*(-?\d+|0x[0-9a-f]+)\s*(E[A-Z]+)?/) ?? line.match(/\(\s*([\d.]+) ms\s*\):\s.*?\.\.\. \[continued\]: (\w+)\(\)\)\s*=\s*(-?\d+)\s*(E[A-Z]+)?/)
    if (!m) { if (/\.\.\.\s*$/.test(line)) open++; else if (line.trim()) unparsed++; continue }
    const k = m[4] ? `${m[2]}!${m[4]}` : m[2]
    n[k] = (n[k] ?? 0) + 1; us[k] = (us[k] ?? 0) + Number(m[1]) * 1000
  }
  for (const k in us) us[k] = Math.round(us[k] * 10) / 10
  return { n, us, lost, unparsed, open }
}

function perfData(t) {
  const r = spawnSync('perf', ['script', '-i', t.file], { encoding: 'utf8', maxBuffer: 1 << 30 })
  const kinds = {}; let samples = 0, user = 0
  for (const block of (r.stdout ?? '').split('\n\n')) {
    const lines = block.split('\n').filter((l) => /^\t\s*[0-9a-f]+ /.test(l))
    if (!lines.length) continue
    samples++
    if (!lines[0].includes('[kernel')) { user++; continue }
    const stack = lines.filter((l) => l.includes('[kernel')).join('\n')
    let k
    if (/exc_page_fault|do_user_addr_fault|handle_mm_fault/.test(stack)) k = 'page_fault'
    else {
      const m = stack.match(/__(?:x64|se|do)_sys_(\w+)/)
      if (m) k = m[1]
      else if (/asm_sysvec|common_interrupt|sysvec_/.test(stack)) k = 'interrupt'
      else if (/syscall_exit_to_user_mode|do_syscall_64|entry_SYSCALL/.test(stack)) k = 'syscall_entry_exit'
      else k = 'other_kernel'
    }
    kinds[k] = (kinds[k] ?? 0) + 1
  }
  const us = (n) => n * PERIOD_NS / 1000
  return { samples, total_us: us(samples), user_us: us(user), kernel_us: us(samples - user), kinds_us: Object.fromEntries(Object.entries(kinds).map(([k, n]) => [k, us(n)])), stderr: (r.stderr ?? '').slice(0, 200) }
}

export async function report(t, meta, msgs) {
  const secs = (t.b.at - t.a.at) / 1000
  const d = Object.fromEntries(['cpu_ms', 'user_ms', 'sys_ms', 'minflt', 'majflt', 'ctxv', 'ctxn'].map((k) => [k, t.b[k] - t.a[k]]))
  let data = null
  try {
    if (t.tool === 'strace') data = await straceData(t)
    else if (t.tool === 'perf') data = perfData(t)
    else if (t.tool === 'trace') {
      data = await traceData(t)
      if (meta.rep === 1 && t.win === 'pace') console.log(`KTRACE ${meta.program ?? ''} ${meta.dir} ${meta.gap} ${t.arm}\n${readFileSync(t.file, 'utf8').split('\n').slice(40, 100).join('\n')}\nKTRACE-END`)
    }
  } catch (e) { data = { error: String(e) } }
  if (data?.seq) { if (meta.rep === 1 && t.win === 'pace') console.log(`KSEQ ${meta.program} ${meta.dir} ${meta.gap} ${t.arm}\n${data.seq.slice(300, 700).join('\n')}\nKSEQ-END`); delete data.seq }
  console.log(`KJSON ${JSON.stringify({ ...meta, arm: t.arm, win: t.win, msgs, secs, threads: t.b.threads, ...d, data })}`)
  if (t.child) rmSync(t.file, { force: true })
}
