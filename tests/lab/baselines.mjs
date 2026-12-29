// baselines.mjs [--control]: record the missing order-parity baselines and keep the result insertion-only (the additive writer re-sorts the
// whole file, so its own diff moves lines). --control first removes one recorded entry and requires exactly that one to come back.
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'

const file = 'packages/compiler/test/ts7/baselines/order-parity.json'
const committed = readFileSync(file, 'utf8')
const eol = committed.includes('\r\n') ? '\r\n' : '\n'
const control = process.argv.includes('--control')
const isKey = (l) => /^  "<repo>\/.*": \{$/.test(l)
const keyOf = (l) => JSON.parse(l.trim().slice(0, -3))
function block(lines, at) {
  let end = at
  while (!/^  \},?$/.test(lines[end])) end++
  return lines.slice(at, end + 1)
}
const without = (text, key) => {
  const lines = text.split(eol)
  const at = lines.findIndex((l) => isKey(l) && keyOf(l) === key)
  lines.splice(at, block(lines, at).length)
  return lines.join(eol)
}
let original = committed
let removed = null
if (control) {
  removed = Object.keys(JSON.parse(committed).entries).find((k) => k.includes('/tests/corpus/'))
  original = without(committed, removed)
  writeFileSync(file, original)
}
const r = spawnSync('pnpm', ['exec', 'vitest', 'run', 'packages/compiler/test/ts7/order-parity.test.ts'], { stdio: 'inherit', shell: true, env: { ...process.env, SCRIPTC_UPDATE_BASELINES: '1' } })
if (r.status !== 0) process.exit(r.status ?? 1)
const generated = readFileSync(file, 'utf8')
const before = JSON.parse(original).entries
const after = JSON.parse(generated).entries
const added = Object.keys(after).filter((k) => !(k in before)).sort()
const changed = Object.keys(before).filter((k) => k in after && JSON.stringify(before[k]) !== JSON.stringify(after[k]))
const gen = generated.split(/\r?\n/)
const lines = original.split(eol)
for (const key of added) {
  const entry = block(gen, gen.findIndex((l) => isKey(l) && keyOf(l) === key))
  let at = lines.findIndex((l) => isKey(l) && keyOf(l) > key)
  if (at < 0) {
    // past the last entry: the previous one gains the comma
    at = lines.findLastIndex((l) => /^  \}$/.test(l))
    lines[at] = '  },'
    at++
    entry[entry.length - 1] = '  }'
  } else entry[entry.length - 1] = '  },'
  lines.splice(at, 0, ...entry)
}
writeFileSync(file, lines.join(eol))
JSON.parse(lines.join(eol))
mkdirSync('.baselines', { recursive: true })
writeFileSync('.baselines/order-parity.json', lines.join(eol))
spawnSync('pnpm', ['manifest'], { stdio: 'inherit', shell: true })
spawnSync('pnpm', ['exec', 'vitest', 'run', 'tests/harness/diagnostics.test.ts', '-u', '-t', 'completes-a-required-member'], { stdio: 'inherit', shell: true })
spawnSync('git', ['add', '-N', 'tests/harness/__snapshots__'])
writeFileSync('.baselines/order-parity.patch', execFileSync('git', ['diff', file, 'packages/compiler/surface-manifest.json', 'tests/harness/__snapshots__'], { maxBuffer: 1 << 28 }))
console.log(`baselines: ${added.length} added, ${changed.length} recorded entries differ (left as they were)`)
for (const k of added) console.log(`  + ${k}`)
if (control) {
  const ok = added.length === 1 && added[0] === removed
  console.log(`CONTROL removed baseline comes back: ${ok ? 'fired' : 'DID NOT FIRE'}`)
  writeFileSync(file, committed)
  process.exit(ok ? 0 : 1)
}
