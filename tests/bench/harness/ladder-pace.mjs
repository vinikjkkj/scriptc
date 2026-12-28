/* ladder-pace.mjs <bench-dir> (LAB): replaces the four bursts with a real session's shape: a short warm-up, a quiet connected window, then one message at a
 * time with a gap, sent (LAB_DIR=send) or received (LAB_DIR=recv) on 1:1 chats. Patches the COPY only. */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const file = join(process.argv[2], 'messaging.bench.ts')
const t = readFileSync(file, 'utf8')
const head = "    if (config.scenarios.has('send_1to1')) {\n        await runOne(", tail = "scenarioRecvGroup(client, groups, config.messages))\n    }\n"
const i0 = t.indexOf(head), i2 = t.indexOf(tail) + tail.length
if (i0 < 0 || i2 <= i0 || t.indexOf(head, i0 + 1) >= 0) { console.error(`ladder-pace: scenario block not found (${i0} ${i2})`); process.exit(5) }
const code = `    {
        const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
        const recv = process.env.LAB_DIR === 'recv'
        let got: (() => void) | null = null
        client.on('message', () => { if (got !== null) got() })
        const one = async (i: number) => {
            const contact = contacts[i % contacts.length]
            if (!recv) {
                await client.message.send(contact.userJid, { conversation: \`pace \${i}\` })
                return
            }
            const arrived = new Promise<void>((resolve) => { got = () => resolve() })
            await contact.devices[0].sendConversation(\`pace \${i}\`)
            await arrived
        }
        for (let i = 0; i < Number(process.env.LAB_WARM || '100'); i += 1) await one(i)
        await sleep(Number(process.env.LAB_SETTLE_S || '30') * 1000)
        const idle = Number(process.env.LAB_IDLE_S || '0')
        if (idle > 0) {
            console.log('@@WIN idle begin')
            await sleep(idle * 1000)
            console.log('@@WIN idle end')
        }
        const gap = Number(process.env.LAB_GAP || '1000')
        const end = performance.now() + Number(process.env.LAB_WIN_S || '240') * 1000
        console.log('@@WIN pace begin')
        let n = 100
        while (performance.now() < end) {
            await one(n)
            n += 1
            console.log('@@T')
            await sleep(gap)
        }
        console.log('@@WIN pace end')
        const after = Number(process.env.LAB_AFTER_S || '0')
        if (after > 0) {
            console.log('@@WIN after begin')
            await sleep(after * 1000)
            console.log('@@WIN after end')
        }
    }
`
writeFileSync(file, t.slice(0, i0) + code + t.slice(i2))
console.log('ladder-pace: applied')
