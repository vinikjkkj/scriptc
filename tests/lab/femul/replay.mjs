// replay.mjs ARGV_TRACE BUILT_OUT WANTED_OUT: run the traced C compiler command lines again (the program's C was edited in place), then copy.
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { dirname } from 'node:path'
const [trace, built, wanted] = process.argv.slice(2)
rmSync(built, { force: true })
for (const line of readFileSync(trace, 'utf8').split('\n')) {
  if (!line) continue
  const { argv } = JSON.parse(line)
  const o = argv[argv.indexOf('-o') + 1]
  if (o) mkdirSync(dirname(o), { recursive: true })
  const r = spawnSync(argv[0], argv.slice(1), { stdio: 'inherit' })
  if (r.status !== 0) process.exit(1)
}
copyFileSync(built, wanted)
