// ladder-sparse.mjs <bench-dir> (LAB): after the scenarios, one 1:1 send every 500 ms for 60 s; the process CPU of those 60 s.
import { readFileSync, writeFileSync } from 'node:fs'
const file = `${process.argv[2]}/messaging.bench.ts`
let t = readFileSync(file, 'utf8')
const a = "scenarioRecvGroup(client, groups, config.messages))\n    }\n"
if (t.split(a).length !== 2) { console.error('ladder-sparse: anchor not found once'); process.exit(5) }
t = t.replace(a, a + `    if (process.env.ZAPO_BENCH_SPARSE === '1') {
        await new Promise<void>((r) => setTimeout(r, 2000))
        console.error('LABSPARSE begin')
        const c0 = process.cpuUsage()
        const t0 = Date.now()
        for (let i = 0; i < 120; i += 1) {
            await client.message.send(contacts[i % contacts.length].userJid, { conversation: 'sparse' })
            await new Promise<void>((r) => setTimeout(r, 500))
        }
        const c = process.cpuUsage(c0)
        console.error('LABSPARSE end cpu_us=' + (c.user + c.system) + ' wall_ms=' + (Date.now() - t0))
    }
`)
writeFileSync(file, t)
console.log('ladder-sparse: applied')
