/* ladder-afteridle.mjs <bench-dir> (LAB): connected idle windows around two equal bursts, the last one long (100 s, past the retry store's 60 s TTL). Patches the COPY only. */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const file = join(process.argv[2], 'messaging.bench.ts')
const t = readFileSync(file, 'utf8')
const idle = (tag, ms) => `    console.log('@@IDLE ${tag} begin')\n    await new Promise<void>((r) => setTimeout(r, ${ms}))\n    console.log('@@IDLE ${tag} end')\n`
const head = "    if (config.scenarios.has('send_1to1')) {\n        await runOne(", tail = "scenarioRecvGroup(client, groups, config.messages))\n    }\n"
const i0 = t.indexOf(head), i2 = t.indexOf(tail) + tail.length, i1 = t.indexOf("    if (config.scenarios.has('send_group'))", i0)
if (i0 < 0 || i1 <= i0 || i2 <= i1 || t.indexOf(head, i0 + 1) >= 0) { console.error(`ladder-afteridle: scenario block not found (${i0} ${i1} ${i2})`); process.exit(5) }
const one = t.slice(i0, i1), grp = t.slice(i1, i2)
writeFileSync(file, t.slice(0, i0) + idle('before', 10000) + one + idle('one1', 10000) + grp + idle('grp1', 10000) + one + idle('one2', 10000) + grp + idle('grp2', 100000) + t.slice(i2))
console.log('ladder-afteridle: applied')
