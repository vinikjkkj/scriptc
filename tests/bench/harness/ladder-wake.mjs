// ladder-wake.mjs <bench-dir> (LAB): under ZAPO_BENCH_WAKE=1 the connected bench runs the idle windows instead of its scenarios, then leaves.
import { readFileSync, writeFileSync } from 'node:fs'
const file = `${process.argv[2]}/messaging.bench.ts`
let t = readFileSync(file, 'utf8')
const a = "    if (config.scenarios.has('send_1to1')) {\n        await runOne("
if (t.split(a).length !== 2) { console.error('ladder-wake: anchor not found once'); process.exit(5) }
t = t.replace(a, `    if (process.env.ZAPO_BENCH_WAKE === '1') {
        const nap = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
        await client.message.send(contacts[0].userJid, { conversation: 'warm' })
        for (const [every, secs] of [[0, 60], [500, 30], [5000, 60], [60000, 180]]) {
            await nap(15000)
            console.error('LABWIN begin ' + every)
            const end = Date.now() + secs * 1000
            let n = 0
            if (every === 0) await nap(secs * 1000)
            else {
                while (Date.now() < end) {
                    await client.message.send(contacts[n % contacts.length].userJid, { conversation: 'sparse' })
                    n += 1
                    await nap(every)
                }
            }
            console.error('LABWIN end ' + every + ' sends=' + n)
        }
        await nap(2000)
        process.exit(0)
    }
` + a)
writeFileSync(file, t)
console.log('ladder-wake: applied')
