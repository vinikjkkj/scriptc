// ladder-pace.mjs <bench-dir> (LAB): with ZAPO_BENCH_PACE=1, after the scenarios: 60 sends one a second, then 60 s of silence, marked on stderr.
import { readFileSync, writeFileSync } from 'node:fs'
const file = `${process.argv[2]}/messaging.bench.ts`
let t = readFileSync(file, 'utf8')
const a = "scenarioRecvGroup(client, groups, config.messages))\n    }\n"
if (t.split(a).length !== 2) { console.error('ladder-pace: anchor not found once'); process.exit(5) }
t = t.replace(a, a + `    if (process.env.ZAPO_BENCH_PACE === '1') {
        await new Promise<void>((r) => setTimeout(r, 2000))
        console.error('LABPACE paced-begin')
        for (let i = 0; i < 60; i += 1) {
            await client.message.send(contacts[i % contacts.length].userJid, { conversation: 'paced' })
            await new Promise<void>((r) => setTimeout(r, 1000))
        }
        console.error('LABPACE paced-end')
        await new Promise<void>((r) => setTimeout(r, 60000))
        console.error('LABPACE silence-end')
    }
`)
writeFileSync(file, t)
console.log('ladder-pace: applied')
