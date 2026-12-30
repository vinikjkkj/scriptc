// tc-msg.mjs <store> <bin> <out-dir> (typecount): paced send and paced receive of the messaging bench; TC=1 keeps the dumps at the window's ends, TC=0 records perf.
import { spawn, spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync } from 'node:fs'
const [store, bin, out] = process.argv.slice(2)
const ROOT = process.env.BENCH_DIR, TREE = process.env.TREE, TC = process.env.TC === '1'
mkdirSync(out, { recursive: true })
let bad = 0
for (const dir of ['send', 'recv']) {
  const arm = `pace-${dir}`, dump = `${out}/tc-${arm}.txt`
  if (spawnSync(process.execPath, [`${ROOT}/harness/resetdb.mjs`, store], { stdio: 'inherit' }).status !== 0) process.exit(3)
  const env = { ...process.env, ...(TC ? { SCR_TC_OUT: dump } : {}), LAB_CHAT: 'est', LAB_DIR: dir, LAB_GAP: '1000', LAB_IDLE_S: '10', LAB_WIN_S: '120', LAB_AFTER_S: '5',
    ZAPO_BENCH_SCENARIOS: 'send_1to1,recv_1to1', ZAPO_BENCH_CONTACTS: '5', ZAPO_BENCH_STORE: store, ZAPO_BENCH_JSON: '1' }
  const p = spawn(bin, [], { cwd: TREE, env, stdio: ['ignore', 'pipe', 'pipe'] })
  let msgs = 0, rec = null, tail = '', seen = 0
  const mark = (end) => {
    seen++
    if (TC) { try { copyFileSync(dump, `${dump}.${end ? 'end' : 'start'}`) } catch (e) { console.log(`[tc] ${e.message}`) } }
    else if (!end) rec = spawn('perf', ['record', '-F', '1999', '-p', String(p.pid), '-o', `${out}/perf-${arm}.data`], { stdio: 'ignore' })
    else rec?.kill('SIGINT') // our own child
  }
  p.stderr.on('data', (d) => { for (const l of d.toString().split('\n')) if (l.startsWith('[tc]') || /error/i.test(l)) console.log(l.slice(0, 200)) })
  p.stdout.on('data', (d) => {
    const lines = (tail + d.toString()).split('\n'); tail = lines.pop()
    for (const l of lines) {
      if (l === '@@T') msgs++
      else if (l.startsWith('@@WIN pace begin')) { msgs = 0; mark(false) }
      else if (l.startsWith('@@WIN pace end')) mark(true)
    }
  })
  const code = await new Promise((r) => p.on('exit', (c, s) => r(c ?? s)))
  if (rec && rec.exitCode === null && rec.signalCode === null) await new Promise((r) => rec.on('exit', r))
  console.log(`PACE ${arm} exit=${code} msgs=${msgs} marks=${seen}`)
  if (code !== 0 || seen !== 2 || msgs < 100) bad = 1
}
process.exit(bad)
