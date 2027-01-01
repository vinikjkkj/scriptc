// LAB (viewlayout): passes.mjs REPS label:binary...: cycle passes of the redis bench by phase, counted with uprobes on the shipped binary (bpftrace),
// at SCR_CYCLE_IDLE_PACE 64 and 40. I = a pass the between-turns trigger ran, R = any other (the release trigger, the quiet pass, exit); turns = idle calls.
import { spawn, spawnSync } from 'node:child_process'
const [reps, ...bins] = process.argv.slice(2), TREE = process.env.TREE
const now = () => Number(process.hrtime.bigint())
const script = (bin) => `BEGIN { printf("READY\\n"); }
uprobe:${bin}:scr_collect_cycles_idle { @in[tid] = 1; @h[nsecs / 20000000, 0] = count(); }
uretprobe:${bin}:scr_collect_cycles_idle { delete(@in[tid]); }
uprobe:${bin}:scr_collect_cycles { @h[nsecs / 20000000, @in[tid] ? 1 : 2] = count(); }`
for (const spec of bins) {
  const label = spec.slice(0, spec.indexOf(':')), bin = spec.slice(spec.indexOf(':') + 1)
  for (let rep = 0; rep < Number(reps); rep++) for (const pace of rep % 2 ? ['40', '64'] : ['64', '40']) {
    if (spawnSync(process.env.BENCH_NODE || 'node', [`${process.env.BENCH_DIR}/harness/resetdb.mjs`, 'redis'], { stdio: 'inherit' }).status !== 0) process.exit(3)
    const probe = spawn('sudo', ['env', 'BPFTRACE_PERF_RB_PAGES=4096', 'bpftrace', '-B', 'line', '-e', script(bin)], { stdio: ['ignore', 'pipe', 'pipe'] })
    const events = []
    let buf = '', err = ''
    const ready = new Promise((ok) => {
      probe.stdout.on('data', (d) => {
        buf += d
        const l = buf.split('\n'); buf = l.pop()
        for (const x of l) {
          if (x === 'READY') ok()
          else if (x.startsWith('@h[')) { const m = /^@h\[(\d+), (\d)\]: (\d+)/.exec(x); if (m) events.push([Number(m[1]) * 2e7, 'TIR'[Number(m[2])], Number(m[3])]) }
          else if (x) err += x + '\n'
        }
      })
    })
    probe.stderr.on('data', (d) => { err += d })
    const closed = new Promise((ok) => probe.on('close', ok))
    await Promise.race([ready, closed])
    const env = { ...process.env, ZAPO_BENCH_STORE: 'redis', ZAPO_BENCH_JSON: '1', SCR_CYCLE_IDLE_PACE: pace, SCR_TEXT_DROP_DRY: '1' }
    delete env.ZAPO_BENCH_MESSAGES
    const p = spawn(bin, [], { cwd: TREE, env, stdio: ['ignore', 'pipe', 'ignore'] })
    const marks = []
    let o = ''
    p.stdout.on('data', (d) => {
      o += d
      const l = o.split('\n'); o = l.pop()
      for (const x of l) { const m = /^\[phase-(begin|end)\] (\w+)/.exec(x); if (m) marks.push({ t: now(), w: m[1], ph: m[2] }) }
    })
    const code = await new Promise((ok) => p.on('close', ok))
    await new Promise((ok) => setTimeout(ok, 1500))
    spawnSync('sudo', ['pkill', '-INT', '-x', 'bpftrace'])
    await closed
    const by = {}
    for (const [t, k, n] of events.sort((x, y) => x[0] - y[0])) {
      let s = 'setup'
      for (const m of marks) { if (m.t > t) break; s = m.w === 'begin' ? m.ph : `after_${m.ph}` }
      ;(by[s] ??= { T: 0, I: 0, R: 0 })[k] += n
    }
    const lost = /Lost (\d+) events/.exec(err)
    console.log(`PASSRUN ${label} pace=${pace} rep=${rep} exit=${code} lost=${lost ? lost[1] : 0} total=${['T', 'I', 'R'].map((k) => `${k}:${events.filter((e) => e[1] === k).reduce((a, e) => a + e[2], 0)}`).join(',')} marks=${marks.length} ${['setup', 'send_1to1', 'recv_1to1', 'send_group', 'recv_group'].map((s) => `${s}:turns=${by[s]?.T ?? 0},idle=${by[s]?.I ?? 0},other=${by[s]?.R ?? 0}`).join(' ')}`)
    if (!events.length) console.log(`PASSERR ${err.slice(-1500)}`)
  }
}
