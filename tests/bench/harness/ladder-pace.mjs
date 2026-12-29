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
        // LAB_PARITY=1: the texts the client received, for the answer compare of the arms
        const texts: string[] = []
        client.on('message', (e) => { if (process.env.LAB_PARITY === '1') texts.push(String(e.message?.conversation)); if (got !== null) got() })
        // LAB_CHAT=first: every message goes to / comes from a contact never seen before. Default: an established chat with 5 contacts.
        const est = process.env.LAB_CHAT !== 'first'
        const peers = est ? 5 : contacts.length
        // LAB (ram10) LAB_TRAIN=1: the profiling run — other contacts, other texts, send and receive in turn
        const train = process.env.LAB_TRAIN === '1'
        const off = train ? 5 : 0
        // LAB (ram10) LAB_GROUP=1: the same paced session on one group with established members: our sends go to the group, what we
        // receive comes from eight members in turn
        const group = process.env.LAB_GROUP === '1' ? groups[0] : null
        const lat: number[] = []
        let timing = false
        const one = async (i: number) => {
            if (group !== null) {
                const t0 = performance.now()
                if (process.env.LAB_DIR !== 'recv') {
                    await client.message.send(group.groupJid, { conversation: \`pace \${i}\` })
                } else {
                    const arrived = new Promise<void>((resolve) => { got = () => resolve() })
                    await group.members[i % 8].sendGroupConversation(group.groupJid, \`pace \${i}\`)
                    await arrived
                }
                if (timing) lat.push(performance.now() - t0)
                return
            }
            const recv = train ? i % 2 === 1 : process.env.LAB_DIR === 'recv'
            const contact = contacts[off + (i % peers)]
            if (!recv) {
                await client.message.send(contact.userJid, { conversation: \`\${train ? 'train' : 'pace'} \${i}\` })
                return
            }
            const arrived = new Promise<void>((resolve) => { got = () => resolve() })
            await contact.devices[0].sendConversation(\`pace \${i}\`)
            await arrived
        }
        if (est && group === null) {
            // ours to every device, which decrypts it; then each device replies, so both sides leave the pre-key stage
            for (let c = 0; c < peers; c += 1) {
                const contact = contacts[off + c]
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
        if (train) {
            console.log('TRAIN-WARM')
            for (let i = 0; i < 80; i += 1) {
                await one(i)
                await sleep(i % 10 === 9 ? 2500 : 200)
            }
            await sleep(3000)
            console.log('TRAIN done')
        }
        const enc = async () => (group !== null ? group.members[0] : contacts[0].devices[0]).labEnc()
        for (let i = 0; !train && i < Number(process.env.LAB_WARM || '100'); i += 1) await one(i)
        await sleep(train ? 0 : Number(process.env.LAB_SETTLE_S || '30') * 1000)
        const idle = Number(process.env.LAB_IDLE_S || '0')
        if (idle > 0) {
            console.log('@@WIN idle begin')
            await sleep(idle * 1000)
            console.log('@@WIN idle end')
        }
        const gap = Number(process.env.LAB_GAP || '1000')
        const end = performance.now() + (train ? 0 : Number(process.env.LAB_WIN_S || '240') * 1000)
        console.log('@@ENC begin ' + (await enc()))
        console.log('@@WIN pace begin')
        timing = true
        let n = 100
        // LAB_BURST=k: k messages a gap apart, then LAB_BURST_QUIET_S of nothing, again until the window ends
        const burst = Number(process.env.LAB_BURST || '0')
        const count = Number(process.env.LAB_COUNT || '0')
        while (count > 0 ? n - 100 < count : performance.now() < end) {
            await one(n)
            n += 1
            console.log('@@T')
            await sleep(burst > 0 && (n - 100) % burst === 0 ? Number(process.env.LAB_BURST_QUIET_S || '30') * 1000 : gap)
        }
        console.log('@@WIN pace end')
        if (group !== null) {
            const s = [...lat].sort((a, b) => a - b)
            console.log(\`LAT p50=\${s[Math.floor(s.length / 2)]} p99=\${s[Math.floor(s.length * 0.99)]} n=\${s.length}\`)
        }
        if (process.env.LAB_PARITY === '1') {
            let h = 7
            for (const c of texts.join('|')) h = (h * 31 + c.charCodeAt(0)) | 0
            console.log(\`PARITY msgs=\${n - 100} received=\${texts.length} texts=\${h} enc=\${await enc()}\`)
        }
        console.log('@@ENC end ' + (await enc()))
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
patch(file, [['interface PeerHandle {\n', 'interface PeerHandle {\n    labExpect(): Promise<string>\n    labEnc(): Promise<string>\n']])
patch(join(dir, 'server-rpc.ts'), [
    ['export interface RemotePeerHandle {\n', 'export interface RemotePeerHandle {\n    labExpect(): Promise<string>\n    labEnc(): Promise<string>\n'],
    ['    public async peerReplaySentMessage(\n', "    public async labEncCounts(): Promise<string> {\n        return ((await this.call('labEnc', {})) as { counts: string }).counts\n    }\n\n    public async peerReplaySentMessage(\n"],
    ['        return {\n            peerId,\n', '        return {\n            peerId,\n            labExpect: async () => (await this.peerExpectMessage(peerId)).encType,\n            labEnc: () => this.labEncCounts(),\n']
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
// LAB (ram10) LAB_GROUPBUILD=1: every group member has two devices (the phone and one companion); the group lists the phone
if (process.env.LAB_GROUPBUILD === '1') {
    patch(join(dir, 'server-rpc.ts'), [
        ['                await this.ensurePreKeyPool(1)\n                const jid', '                await this.ensurePreKeyPool(2)\n                const jid'],
        ['                const result = await this.createFakePeer({ jid })\n                memberPeerIds.push(result.peerId)\n                memberHandles.push(this.makePeerHandle(result.peerId))\n', '                const result = await this.createFakePeerWithDevices({ userJid: jid, deviceIds: [0, 1] })\n                memberPeerIds.push(result.devicePeerIds[0]!)\n                memberHandles.push(this.makePeerHandle(result.devicePeerIds[0]!))\n']
    ])
    console.log('ladder-pace: group devices applied')
}
