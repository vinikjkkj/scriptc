// flood-server.mjs <bench-dir> (LAB, agentreq): after ladder-pace, the FAKE SERVER (Node) floods the client with at most LAB_BACKLOG frames ahead
// (0 = no bound). The client binary is the shipped one of the paced bench, unchanged: it sends one request after its ENC line and then only receives.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const dir = process.argv[2]
const patch = (path, from, to) => {
  const s = readFileSync(path, 'utf8')
  if (s.split(from).length !== 2) { console.error(`flood-server: ${path}: expected once: ${from.slice(0, 70)}`); process.exit(6) }
  writeFileSync(path, s.replace(from, () => to))
}
const p = join(dir, 'server-process.ts')
patch(p, 'async function handlePeerSendConversation(params: {', 'async function handlePeerSendConversationReal(params: {')
patch(p, 'async function handleStop(): Promise<void> {', `// LAB (agentreq)
const labIds = new Set<string>()
let labStarted = false
let labGroup = ''
let labMembers: string[] = []
function labFlood(group: string): void {
    const g = globalThis as any
    const W = Number(process.env.LAB_BACKLOG || '0'), secs = Number(process.env.LAB_FLOOD_S || '30'), out = process.env.LAB_FLOOD_OUT!
    const ids = group ? labMembers : [...labIds]
    let rx0 = 0, cpu0 = process.cpuUsage()
    let pushed = 0, blocked = 0, err = ''
    const line = (tag: string) => { const c = process.cpuUsage(cpu0); labAppend(out, tag + ' ' + ((g.__labRx ?? 0) - rx0) + ' ' + pushed + ' ' + Math.round(blocked) + ' ' + Math.round((c.user + c.system) / 1000) + ' ' + err + '\\n') }
    void (async () => {
        if (group) try {
            // each sender's key arrives before the flood, one at a time; each takes a one-time prekey of the client
            await handleEnsurePreKeyPool({ requiredHeadroom: ids.length + 4 })
            process.stderr.write('FLOODWARM members=' + ids.length + '\\n')
            for (const peerId of ids) {
                const before = g.__labRx ?? 0, until = Date.now() + 10000
                await handlePeerSendGroupConversation({ peerId, groupJid: group, text: 'key' })
                while ((g.__labRx ?? 0) <= before && Date.now() < until) await new Promise((r) => setTimeout(r, 5))
            }
            await new Promise((r) => setTimeout(r, 1000))
            process.stderr.write('FLOODWARM done handled=' + ((g.__labRx ?? 0)) + '\\n')
        } catch (e) {
            process.stderr.write('FLOODERR warm ' + String((e as Error).stack ?? e).replace(/\\s+/g, ' ').slice(0, 600) + '\\n')
            return
        }
        rx0 = g.__labRx ?? 0
        cpu0 = process.cpuUsage()
        line('@@R')
        const total = Number(process.env.LAB_TOTAL || '0')
        const tick = setInterval(() => line('@@R'), total ? 20 : 200)
        const end = Date.now() + secs * 1000
        try {
            while (total ? pushed < total : Date.now() < end) {
                if (W > 0 && pushed - ((g.__labRx ?? 0) - rx0) >= W) {
                    const s = Date.now()
                    await new Promise((r) => setTimeout(r, 2))
                    blocked += Date.now() - s
                    continue
                }
                const peerId = ids[pushed % ids.length]!
                if (group) await handlePeerSendGroupConversation({ peerId, groupJid: group, text: 'flood ' + pushed })
                else await handlePeerSendConversationReal({ peerId, text: 'flood ' + pushed })
                pushed += 1
                const pace = Number(process.env.LAB_PACE_MS || '0')
                await new Promise((r) => (pace ? setTimeout(r, pace) : setImmediate(r)))
            }
        } catch (e) {
            err = String(e).replace(/\\s+/g, '_').slice(0, 160)
        }
        const last = Date.now() + (total ? 120000 : 30000)
        while (!err && (g.__labRx ?? 0) - rx0 < pushed && Date.now() < last) await new Promise((r) => setTimeout(r, 100))
        clearInterval(tick)
        line('@@DONE')
    })()
}

async function handlePeerSendConversation(params: { peerId: string; text: string; id?: string; tamperMode?: 'last-byte-xor-ff' }): Promise<void> {
    // the client binary sends one request after its ENC line, then only receives
    if ((globalThis as any).__labArmed && !labStarted) { labStarted = true; labFlood(Number(process.env.LAB_SIZE || '1') > 1 ? labGroup : ''); return }
    labIds.add(params.peerId)
    return handlePeerSendConversationReal(params)
}

async function handleStop(): Promise<void> {`)
patch(p, 'function handleCreateFakeGroup(params: {', `function handleCreateFakeGroup(params: Parameters<typeof handleCreateFakeGroupReal>[0]): void {
    labGroup = params.groupJid
    labMembers = params.participantPeerIds.slice(0, 8)
    return handleCreateFakeGroupReal(params)
}

function handleCreateFakeGroupReal(params: {`)
patch(p, "    labEnc: (async () => ({", "    labEnc: (async () => ((globalThis as any).__labArmed = true, {")
patch(p, "?? {}) })) as (p: Record<string, unknown>) => Promise<unknown>,", "?? {}) })) as (p: Record<string, unknown>) => Promise<unknown>,")
writeFileSync(p, "import { appendFileSync as labAppend } from 'node:fs'\n" + readFileSync(p, 'utf8'))
// that file is shared by every cell of a job: patched once, or each cell counts every receipt once more
if (!readFileSync(join(dir, '../src/api/FakeServerSession.ts'), 'utf8').includes('__labRx')) patch(join(dir, '../src/api/FakeServerSession.ts'), '        for (const listener of this.inboundStanzaListeners) {\n', "        if (node.tag === 'receipt') (globalThis as any).__labRx = ((globalThis as any).__labRx ?? 0) + 1\n        for (const listener of this.inboundStanzaListeners) {\n")
console.log('flood-server: applied')
