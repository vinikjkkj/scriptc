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
    let rx0 = 0, cpu0 = process.cpuUsage(), tags0: Record<string, number> = {}
    const N = Number(process.env.LAB_FLOOD_N || '0'), tickMs = Number(process.env.LAB_TICK_MS || '200')
    const tags = () => { const d: Record<string, number> = {}; for (const k in (g.__labTags ?? {})) { const v = g.__labTags[k] - (tags0[k] ?? 0); if (v) d[k] = v } return JSON.stringify(d).replace(/\\s/g, '_') }
    let pushed = 0, blocked = 0, err = ''
    const line = (tag: string) => { const c = process.cpuUsage(cpu0); labAppend(out, tag + ' ' + ((g.__labRx ?? 0) - rx0) + ' ' + pushed + ' ' + Math.round(blocked) + ' ' + Math.round((c.user + c.system) / 1000) + ' ' + err + ' ' + tags() + '\\n') }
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
        tags0 = { ...(g.__labTags ?? {}) }
        line('@@R')
        await new Promise((r) => setTimeout(r, Number(process.env.LAB_START_DELAY_MS || '0')))
        const tick = setInterval(() => line('@@R'), tickMs)
        const end = Date.now() + secs * 1000
        try {
            while (Date.now() < end && (N === 0 || pushed < N)) {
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
                await new Promise((r) => setImmediate(r))
            }
        } catch (e) {
            err = String(e).replace(/\\s+/g, '_').slice(0, 160)
        }
        const last = Date.now() + 30000
        while (!err && (g.__labRx ?? 0) - rx0 < pushed && Date.now() < last) await new Promise((r) => setTimeout(r, 100))
        clearInterval(tick)
        line('@@DONE')
        setTimeout(() => line('@@LATE'), 12000)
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
patch(join(dir, '../src/api/FakeServerSession.ts'), '        for (const listener of this.inboundStanzaListeners) {\n', "        if (node.tag === 'receipt') (globalThis as any).__labRx = ((globalThis as any).__labRx ?? 0) + 1\n        { const t = ((globalThis as any).__labTags ??= {}); const k = node.tag + ':' + (node.attrs.type ?? '') + ':' + (node.attrs.class ?? ''); t[k] = (t[k] ?? 0) + 1; const l = Array.isArray(node.content) ? node.content.find((c: any) => c.tag === 'list') : undefined; if (l && Array.isArray(l.content)) t[k + ':listed'] = (t[k + ':listed'] ?? 0) + l.content.length }\n        for (const listener of this.inboundStanzaListeners) {\n")
console.log('flood-server: applied')
