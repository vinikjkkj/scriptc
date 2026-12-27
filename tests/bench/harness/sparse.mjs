// sparse.mjs <program> <bin> (LAB): five interleaved reps of after (the quiet pass), before (SCR_IDLE_COLLECT=0, same binary) and Node.
import { spawnSync } from 'node:child_process'
const [program, bin] = process.argv.slice(2)
const store = program.replace('messaging-', ''), NODE = process.env.BENCH_NODE || 'node', ROOT = process.env.BENCH_DIR, TREE = process.env.TREE
const arms = [['after', [bin], {}], ['before', [bin], { SCR_IDLE_COLLECT: '0' }], ['node', [NODE, '--import', 'tsx', `packages/fake-server/bench-messaging-${store}/messaging.bench.ts`], {}]]
for (let rep = 1; rep <= 5; rep++) {
  for (const [name, cmd, extra] of arms) {
    if (spawnSync(NODE, [`${ROOT}/harness/resetdb.mjs`, store], { stdio: 'inherit' }).status !== 0) process.exit(3)
    const r = spawnSync(cmd[0], cmd.slice(1), { cwd: TREE, maxBuffer: 1 << 28, timeout: 900e3, env: { ...process.env, ...extra, ZAPO_BENCH_STORE: store, ZAPO_BENCH_SPARSE: '1', SCR_IDLE_COLLECT_STAT: '1' } })
    const lines = r.stderr.toString().split('\n')
    const i = lines.findIndex((l) => l === 'LABSPARSE begin'), j = lines.findIndex((l) => l.startsWith('LABSPARSE end'))
    const passes = i >= 0 && j > i ? lines.slice(i, j).filter((l) => l.startsWith('[idlecollect]')) : []
    const freed = passes.reduce((s, l) => s + Number(/ freed=(\d+) /.exec(l)[1]), 0)
    console.log(`SPARSE ${program} rep=${rep} arm=${name} exit=${r.status} ${j >= 0 ? lines[j].slice(14) : 'NO-END'} quiet_passes=${passes.length} freed=${freed}`)
    for (const l of passes.slice(0, 6)) console.log(`  ${l}`)
  }
}
