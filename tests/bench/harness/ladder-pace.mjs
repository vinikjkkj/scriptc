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
        // LAB_CHAT=first: every message goes to / comes from a contact never seen before. Default: an established chat with 5 contacts.
        const est = process.env.LAB_CHAT !== 'first'
        const peers = est ? 5 : contacts.length
        const one = async (i: number) => {
            const contact = contacts[i % peers]
            if (!recv) {
                await client.message.send(contact.userJid, { conversation: \`pace \${i}\` })
                return
            }
            const arrived = new Promise<void>((resolve) => { got = () => resolve() })
            await contact.devices[0].sendConversation(\`pace \${i}\`)
            await arrived
        }
        if (est) {
            // ours to every device, which decrypts it; then each device replies, so both sides leave the pre-key stage
            for (let c = 0; c < peers; c += 1) {
                const contact = contacts[c]
                const opened = contact.devices.map((d) => d.labExpect())
                await client.message.send(contact.userJid, { conversation: \`open \${c}\` })
                await Promise.all(opened)
                for (let d = 0; d < contact.devices.length; d += 1) {
                    const arrived = new Promise<void>((resolve) => { got = () => resolve() })
                    await contact.devices[d].sendConversation(\`reply \${c}\`)
                    await arrived
                }
            }
        }
        const enc = async () => contacts[0].devices[0].labEnc()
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
        console.log('@@ENC begin ' + (await enc()))
        console.log('@@WIN pace begin')
        let n = 100
        // LAB_BURST=k: k messages a gap apart, then LAB_BURST_QUIET_S of nothing, again until the window ends
        const burst = Number(process.env.LAB_BURST || '0')
        while (performance.now() < end) {
            const t0 = performance.now()
            await one(n)
            console.log('@@L ' + (performance.now() - t0).toFixed(2))
            n += 1
            console.log('@@T')
            await sleep(burst > 0 && (n - 100) % burst === 0 ? Number(process.env.LAB_BURST_QUIET_S || '30') * 1000 : gap)
        }
        console.log('@@WIN pace end')
        console.log('@@ENC end ' + (await enc()))
        if (!recv) {
            // the answer is unchanged: every device of every contact decrypts the text that was sent
            let ok = 0, bad = 0
            for (let c = 0; c < peers; c += 1) {
                const texts = contacts[c].devices.map((d) => d.labText())
                await client.message.send(contacts[c].userJid, { conversation: \`proof \${c}\` })
                for (const t of await Promise.all(texts)) if (t === \`proof \${c}\`) ok += 1; else bad += 1
            }
            console.log(\`@@TEXT \${ok} \${bad}\`)
        }
        const after = Number(process.env.LAB_AFTER_S || '0')
        if (after > 0) {
            console.log('@@WIN after begin')
            await sleep(after * 1000)
            console.log('@@WIN after end')
        }
    }
`
writeFileSync(file, t.slice(0, i0) + code + t.slice(i2))
const patch = (path, pairs) => {
    let s = readFileSync(path, 'utf8')
    if (s.includes(pairs[0][1])) return
    for (const [from, to] of pairs) {
        if (s.split(from).length !== 2) { console.error(`ladder-pace: ${path}: expected once: ${from.slice(0, 70)}`); process.exit(6) }
        s = s.replace(from, () => to)
    }
    writeFileSync(path, s)
}
const dir = process.argv[2]
patch(file, [['interface PeerHandle {\n', 'interface PeerHandle {\n    labExpect(): Promise<string>\n    labText(): Promise<string>\n    labEnc(): Promise<string>\n']])
patch(join(dir, 'server-rpc.ts'), [
    ['export interface RemotePeerHandle {\n', 'export interface RemotePeerHandle {\n    labExpect(): Promise<string>\n    labText(): Promise<string>\n    labEnc(): Promise<string>\n'],
    ['    public async peerReplaySentMessage(\n', "    public async labEncCounts(): Promise<string> {\n        return ((await this.call('labEnc', {})) as { counts: string }).counts\n    }\n\n    public async peerReplaySentMessage(\n"],
    ['        return {\n            peerId,\n', '        return {\n            peerId,\n            labExpect: async () => (await this.peerExpectMessage(peerId)).encType,\n            labText: async () => String((await this.peerExpectMessage(peerId)).conversation),\n            labEnc: () => this.labEncCounts(),\n']
])
patch(join(dir, 'server-process.ts'), [
    ['    peerExpectMessage: handlePeerExpectMessage as', "    labEnc: (async () => ({ counts: JSON.stringify((globalThis as any).__labEnc ?? {}) })) as (p: Record<string, unknown>) => Promise<unknown>,\n    peerExpectMessage: handlePeerExpectMessage as"]
])
patch(join(dir, '../src/api/FakeServerSession.ts'), [
    ['        for (const listener of this.inboundStanzaListeners) {\n', `        if (node.tag === 'message') { // labEnc
            const g = globalThis as any
            const c = (g.__labEnc ??= {})
            const walk = (n: any): void => {
                if (n.tag === 'enc') c['sent_' + n.attrs.type] = (c['sent_' + n.attrs.type] ?? 0) + 1
                if (Array.isArray(n.content)) n.content.forEach(walk)
            }
            walk(node)
        }
        for (const listener of this.inboundStanzaListeners) {\n`]
])
patch(join(dir, '../src/api/FakePeer.ts'), [
    ['        const { type, ciphertext } = await this.ratchet.encrypt(plaintext)\n        const finalCiphertext', "        const { type, ciphertext } = await this.ratchet.encrypt(plaintext)\n        { const c = ((globalThis as any).__labEnc ??= {}); c['recv_' + type] = (c['recv_' + type] ?? 0) + 1 } // labEnc\n        const finalCiphertext"]
])
console.log('ladder-pace: applied')
