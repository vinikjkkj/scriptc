// wake.mjs <program> <bin> (LAB): what a quiet drop saves and costs, one binary, on (the drop) against off (SCR_IDLE_ROM=0), two reps each. Windows of a connected
// session: nothing sent, then one message every 500 ms, 5 s and 60 s. Each arm starts with a cold page cache inside its own cgroup, as a container would.
import { spawn, spawnSync } from 'node:child_process'
import { writeFileSync, chmodSync } from 'node:fs'
import { createRequire } from 'node:module'
import { cgSnap, sample } from './wakesample.mjs'
const [program, bin] = process.argv.slice(2)
const W = process.env.BENCH_WORK, ROOT = process.env.BENCH_DIR, NODE = process.env.BENCH_NODE || 'node', TREE = process.env.TREE
const CG = '/sys/fs/cgroup/labrom'
const sh = (c) => { const r = spawnSync('bash', ['-c', c], { stdio: 'inherit' }); if (r.status !== 0) console.log(`WAKE setup failed (${r.status}): ${c}`) }
writeFileSync(`${W}/incg.sh`, '#!/bin/bash\necho $$ | sudo tee "$LAB_CG/cgroup.procs" >/dev/null\nexec "$@"\n')
chmodSync(`${W}/incg.sh`, 0o755)
let seq = 0
sh('echo +memory | sudo tee /sys/fs/cgroup/cgroup.subtree_control >/dev/null; cat /sys/fs/cgroup/cgroup.controllers /sys/fs/cgroup/cgroup.subtree_control; stat -fc %T /sys/fs/cgroup')
async function arm(rep, name, extra) {
  const cg = `${CG}.${seq++}`
  sh(`sudo mkdir -p ${cg}; sync; echo 3 | sudo tee /proc/sys/vm/drop_caches >/dev/null`)
  sh(`ls ${cg}/memory.current ${cg}/memory.stat || true`)
  const env = { ...process.env, ...extra, LAB_CG: cg, SCR_LAB_WAKE: '1', ZAPO_BENCH_WAKE: '1', SCR_LAB_ROMCOUNT: '1' }
  const tag = `WAKE ${program} rep=${rep} arm=${name}`
  if (program === 'rest') {
    const req = createRequire(process.env.ZB_APP + '/package.json')
    const mysql = req('mysql2/promise')
    const db = `zapo_wake${seq}`
    const c = await mysql.createConnection({ host: process.env.ZAPO_TEST_MYSQL_HOST ?? '127.0.0.1', port: Number(process.env.ZAPO_TEST_MYSQL_PORT ?? 3306), user: 'root', password: process.env.ZAPO_TEST_MYSQL_PASSWORD ?? '' })
    await c.query(`DROP DATABASE IF EXISTS ${db}`); await c.query(`CREATE DATABASE ${db}`); await c.end()
    const e = { ...env, RR_OUT: `${W}/result/${db}`, RR_APPDIR: `${W}/rest`, RR_DBPORT: process.env.ZAPO_TEST_MYSQL_PORT ?? '3306', ZAPO_FAKE_SERVER: `${TREE}/packages/fake-server` }
    const p = spawn(NODE, ['--import', 'tsx', `${ROOT}/rest/arm.mts`, 'arm', db, `${W}/incg.sh`, bin], { cwd: TREE, env: e, stdio: ['ignore', 'pipe', 'inherit'] })
    let buf = ''
    p.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (l === 'LABEVICT') sh('sync; echo 3 | sudo tee /proc/sys/vm/drop_caches >/dev/null'); else if (/^(LABWIN|LABWAKE|LABLAT|LABPRESS)/.test(l)) console.log(`${tag} ${l}`) } })
    const code = await new Promise((r) => p.on('exit', r))
    console.log(`${tag} exit=${code}`)
  } else {
    const store = program.replace('messaging-', '')
    if (spawnSync(NODE, [`${ROOT}/harness/resetdb.mjs`, store], { stdio: 'inherit' }).status !== 0) process.exit(3)
    const p = spawn(`${W}/incg.sh`, [bin], { cwd: TREE, env: { ...env, ZAPO_BENCH_STORE: store }, stdio: ['ignore', 'ignore', 'pipe'] })
    let buf = '', stop = null, rom = 0, text = 0
    p.stderr.on('data', (d) => {
      buf += d
      let i
      while ((i = buf.indexOf('\n')) >= 0) {
        const l = buf.slice(0, i); buf = buf.slice(i + 1)
        if (l === 'LABWAKE romdrop') rom++
        else if (l === 'LABWAKE textdrop') text++
        else if (l.startsWith('LABWIN begin')) { rom = 0; text = 0; p.kill('SIGURG'); stop = sample(p.pid) }
        else if (l.startsWith('LABWIN end')) { p.kill('SIGURG'); console.log(`${tag} ${l} ${stop()} rom=${rom} text=${text}`); stop = null }
        else if (l === 'LABEVICT') sh('sync; echo 3 | sudo tee /proc/sys/vm/drop_caches >/dev/null')
        else if (l === 'LABPRESS') {
          process.env.LAB_CG = cg
          const set = (f, v) => sh(`echo ${v} | sudo tee ${cg}/${f} >/dev/null`)
          console.log(`${tag} LABPRESS before ${cgSnap(p.pid)}`)
          set('memory.swap.max', '0')
          for (const [i, mb] of [16, 12].entries()) {
            setTimeout(() => { set('memory.high', `${mb}M`) }, i * 6000)
            setTimeout(() => { console.log(`${tag} LABPRESS high=${mb}M ${cgSnap(p.pid)}`) }, i * 6000 + 5000)
          }
          setTimeout(() => set('memory.high', 'max'), 12000)
        }
        else if (l.startsWith('LABLAT')) console.log(`${tag} ${l}`)
        else if (l.startsWith('LABWAKE')) console.log(`${tag} ${l}${stop ? ' (before the window)' : ''}`)
      }
    })
    const kill = setTimeout(() => p.kill('SIGKILL'), 1800e3)
    const code = await new Promise((r) => p.on('exit', r))
    clearTimeout(kill)
    console.log(`${tag} exit=${code}`)
  }
}
for (const rep of [1, 2]) {
  await arm(rep, 'on', {})
  await arm(rep, 'off', { SCR_IDLE_ROM: '0' })
}
