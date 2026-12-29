/* ladder-drain.mjs <bench-dir> (LAB): after ladder-afteridle: sixty sends one at a time right after the long idle window, then one send every 100 ms / 500 ms / 1 s / 5 s, a minute each. */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const file = join(process.argv[2], 'messaging.bench.ts')
const t = readFileSync(file, 'utf8')
const at = "console.log('@@IDLE grp2 end')\n"
if (t.split(at).length !== 2) { console.error('ladder-drain: the grp2 window is not there once'); process.exit(5) }
const code = `    {
        const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
        const one = (i: number) => client.message.send(contacts[i % contacts.length].userJid, { conversation: \`drain \${i}\` })
        console.log('@@MARK f60 begin')
        const lat: number[] = []
        for (let i = 0; i < 60; i += 1) {
            const t0 = performance.now()
            await one(i)
            lat.push(Math.round((performance.now() - t0) * 100) / 100)
        }
        console.log(\`@@LAT \${lat.join(',')}\`)
        console.log('@@MARK f60 end')
        if (process.env.LAB_F10) {
            const first: number[] = []
            for (let i = 0; i < 20; i += 1) {
                await sleep(10000)
                const t0 = performance.now()
                await one(i)
                first.push(Math.round((performance.now() - t0) * 100) / 100)
            }
            console.log(\`@@LAT10 \${first.join(',')}\`)
        }
        for (const gap of (process.env.LAB_GAPS || '100,500,1000,5000').split(',').map(Number).filter((g) => g > 0)) {
            console.log(\`@@MARK t\${gap} begin\`)
            const end = performance.now() + 60000
            let n = 0
            while (performance.now() < end) {
                await one(n)
                n += 1
                await sleep(gap)
            }
            console.log(\`@@MARK t\${gap} end\`)
            console.log(\`sent \${n} at \${gap}\`)
        }
    }
`
writeFileSync(file, t.replace(at, at + code))
console.log('ladder-drain: applied')
