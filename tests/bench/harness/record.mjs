// record.mjs <worktree> <entry-dir> <rec.sh> <train.sh> <plain-bin> <order-out> (LAB, cpucore): the training run of `scriptc build --pgo` with the plain binary
// under the external recorder instead of an instrumented binary, then the order file, both through the compiler's own functions.
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
const [wt, entryDir, recSh, trainSh, bin, out] = process.argv.slice(2)
const { runProfiling } = await import(`${wt}/packages/cli/dist/pgo.js`)
const { layoutOrderFromProfile } = await import(`${wt}/packages/compiler/dist/index.js`)
const work = mkdtempSync(join(dirname(out), 'rec-'))
const profilePath = join(work, 'profile.txt')
const run = await runProfiling({ argv: [trainSh], cwd: entryDir, bin: recSh, profilePath, pidPath: join(work, 'pid'), signal: /TRAIN-WARM/, timeoutMs: 600000 })
console.log(`RECORD exit=${run.exitCode} signalled=${run.signalled} timedOut=${run.timedOut}`)
if (run.exitCode !== 0 || !run.signalled || run.timedOut) process.exit(1)
const profile = readFileSync(profilePath, 'utf8')
console.log(profile.split('\n')[0])
const text = layoutOrderFromProfile(bin, profile)
writeFileSync(out, text)
console.log(text.split('\n')[0])
