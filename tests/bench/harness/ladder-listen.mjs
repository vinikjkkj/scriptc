// ladder-listen.mjs <bench-dir> (LAB): a second message listener beside each of the bench's own, skipped when LAB_SKIP is set; the positive control of the call counts
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const p = join(process.argv[2], 'messaging.bench.ts')
let s = readFileSync(p, 'utf8'), n = 0
s = s.replace(/^([ \t]*)client\.on\('message', listener\)[ \t]*$/gm, (m, ind) => { n++; return `${m}\n${ind}if (!process.env.LAB_SKIP) client.on('message', labSecondListener)` })
if (!n) { console.error('ladder-listen: pattern'); process.exit(6) }
writeFileSync(p, s + '\nlet labSeen = 0\nfunction labSecondListener(): void {\n    labSeen++\n    if (labSeen < 0) console.log(labSeen)\n}\n')
console.log(`ladder-listen: ${n} sites`)
