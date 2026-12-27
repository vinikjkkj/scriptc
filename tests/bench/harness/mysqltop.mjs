// lab/dynmysql: mysqltop.mjs REPS STORE label:binary. Stacks of all four phases for one top-down: compiled = perf attached from [phase-begin] to
// [phase-end] (one perf file per phase, script text gzipped into result/); Node = one run under --cpu-prof, with the CLOCK_MONOTONIC time of every
// phase mark beside it, so the profile can be cut by phase offline. REPS runs of each lane.
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
const ROOT = process.env.BENCH_DIR, NODE = process.env.BENCH_NODE || 'node', TREE = process.env.TREE, W = process.env.BENCH_WORK
const [reps, store, arm] = process.argv.slice(2)
const bin = arm.slice(arm.indexOf(':') + 1)
const out = `${W}/result/top`
mkdirSync(out, { recursive: true })
writeFileSync(`${out}/marks.cjs`, "const w = process.stdout.write.bind(process.stdout)\nprocess.stdout.write = (c, ...r) => { if (typeof c === 'string' && c.startsWith('[phase-')) w(`MARK ${process.hrtime.bigint() / 1000n} ${c}`); return w(c, ...r) }\n")
const reset = () => { if (spawnSync(NODE, [`${ROOT}/harness/resetdb.mjs`, store], { stdio: 'inherit' }).status !== 0) process.exit(3) }
for (let rep = 0; rep < Number(reps); rep++) {
  for (const lane of ['node', 'cand']) {
    reset()
    const isNode = lane === 'node'
    const prof = `${out}/node.${rep}`
    const cmd = isNode ? [NODE, '--cpu-prof', `--cpu-prof-dir=${prof}`, '--cpu-prof-interval=250', '--require', `${out}/marks.cjs`, '--import', 'tsx', `packages/fake-server/bench-messaging-${store}/messaging.bench.ts`] : [bin]
    let perf = null, data = null
    const waits = [], marks = [], text = []
    const code = await new Promise((end) => {
      const p = spawn(cmd[0], cmd.slice(1), { cwd: TREE, env: { ...process.env, ZAPO_BENCH_STORE: store, ZAPO_BENCH_JSON: '1' }, stdio: ['ignore', 'pipe', 'inherit'] })
      let buf = ''
      p.stdout.on('data', (d) => {
        buf += d
        const l = buf.split('\n'); buf = l.pop()
        for (const x of l) {
          text.push(x)
          if (x.startsWith('MARK ')) { marks.push(x); continue }
          const m = /^\[phase-(begin|end)\] (.+)$/.exec(x)
          if (!m || isNode) continue
          if (m[1] === 'begin') {
            data = `${W}/top-${rep}-${m[2]}.data`
            perf = spawn('perf', ['record', '-F', '1999', '--call-graph=dwarf,16384', '-p', String(p.pid), '-o', data], { stdio: ['ignore', 'inherit', 'inherit'] })
            const file = data, name = m[2], rec = perf
            waits.push(new Promise((r) => rec.on('close', () => r([name, file]))))
          } else perf?.kill('SIGINT')
        }
      })
      p.on('close', end)
    })
    writeFileSync(`${out}/${lane}.${rep}.stdout.txt`, text.join('\n'))
    console.log(`TOP ${store} ${lane} rep=${rep} exit=${code}`)
    for (const l of text) if (/^\s*[{[]?.*"?(msgs?_?per_?sec|messages|elapsedMs|cpu)/i.test(l) && l.length < 400) console.log(`TOPOUT ${lane} ${l}`)
    for (const [name, file] of await Promise.all(waits)) {
      const t = spawnSync('perf', ['script', '-i', file, '-F', 'comm,ip,sym,dso', '--no-inline'], { encoding: 'utf8', maxBuffer: 1 << 30 }).stdout
      writeFileSync(`${out}/cand.${rep}.${name}.script.gz`, gzipSync(t))
      console.log(`TOP ${store} cand rep=${rep} ${name} samples=${t.split('\n\n').filter((b) => b.trim()).length} hz=1999`)
    }
    if (isNode) {
      writeFileSync(`${out}/node.${rep}.marks.txt`, marks.join('\n'))
      for (const f of readdirSync(prof)) {
        const raw = readFileSync(`${prof}/${f}`)
        console.log(`TOP ${store} node rep=${rep} profile ${f} ${raw.length} bytes marks=${marks.length}`)
        writeFileSync(`${prof}/${f}.gz`, gzipSync(raw))
        spawnSync('rm', [`${prof}/${f}`])
      }
    }
  }
}
