// rs-server.mjs <bench-dir> (LAB, agentreq): after ladder-pace, the FAKE SERVER floods the client, at most 2,000 frames ahead, and reads the client's
// CPU and memory at the moment it counts the k-th receipt. Phase A (the queue waiting after the connect), 60 s of silence, phase B (2,000 more).
import { readFileSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
const dir = process.argv[2]
const lib = pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), 'rs-lib.mjs')).href
const patch = (path, from, to) => {
  const s = readFileSync(path, 'utf8')
  if (s.split(from).length !== 2) { console.error(`rs-server: ${path}: expected once: ${from.slice(0, 70)}`); process.exit(6) }
  writeFileSync(path, s.replace(from, () => to))
}
const p = join(dir, 'server-process.ts')
patch(p, 'async function handlePeerSendConversation(params: {', 'async function handlePeerSendConversationReal(params: {')
patch(p, 'async function handleStop(): Promise<void> {', `// LAB (agentreq)
const labIds = new Set<string>()
let labStarted = false
async function labFlood(): Promise<void> {
    const g = globalThis as any
    const out = process.env.LAB_FLOOD_OUT!, TOTAL = Number(process.env.LAB_TOTAL), W = 2000, ids = [...labIds]
    const emit = (o: any) => labAppend(out, JSON.stringify(o) + '\\n')
    const pid = Number(labRead_(process.env.LAB_PID_FILE!, 'utf8'))
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
    for (const [phase, n] of [['A', TOTAL], ['B', 2000]] as const) {
        if (phase === 'B') await sleep(60000)
        const rx0 = g.__labRx ?? 0, enc0 = g.__labEnc?.recv_msg ?? 0
        let pushed = 0, err = ''
        g.__labHook = (rx: number) => { const k = rx - rx0; if (labPoints.includes(k)) emit({ t: 'p', phase, k, s: labSample(pid) }) }
        emit({ t: 'start', phase, s: labSample(pid) })
        try {
            while (pushed < n) {
                if (pushed - ((g.__labRx ?? 0) - rx0) >= W) { await sleep(1); continue }
                await handlePeerSendConversationReal({ peerId: ids[pushed % ids.length]!, text: 'flood ' + pushed })
                pushed += 1
                await new Promise((r) => setImmediate(r))
            }
        } catch (e) {
            err = String(e).slice(0, 200)
        }
        const last = Date.now() + 600000
        while (!err && (g.__labRx ?? 0) - rx0 < pushed && Date.now() < last) await sleep(20)
        g.__labHook = undefined
        emit({ t: 'done', phase, n, pushed, rx: (g.__labRx ?? 0) - rx0, enc: (g.__labEnc?.recv_msg ?? 0) - enc0, err, s: labSample(pid) })
    }
    emit({ t: 'end' })
}

async function handlePeerSendConversation(params: { peerId: string; text: string; id?: string; tamperMode?: 'last-byte-xor-ff' }): Promise<void> {
    // the client sends one request after its ENC line, then only receives
    if ((globalThis as any).__labArmed && !labStarted) { labStarted = true; void labFlood(); return }
    labIds.add(params.peerId)
    return handlePeerSendConversationReal(params)
}

async function handleStop(): Promise<void> {`)
patch(p, "    labEnc: (async () => ({", "    labEnc: (async () => ((globalThis as any).__labArmed = true, {")
patch(p, "?? {}) })) as (p: Record<string, unknown>) => Promise<unknown>,", "?? {}) })) as (p: Record<string, unknown>) => Promise<unknown>,")
writeFileSync(p, `import { appendFileSync as labAppend, readFileSync as labRead_ } from 'node:fs'\nimport { read as labSample, POINTS as labPoints } from '${lib}'\n` + readFileSync(p, 'utf8'))
patch(join(dir, '../src/api/FakeServerSession.ts'), '        for (const listener of this.inboundStanzaListeners) {\n', "        if (node.tag === 'receipt') { const g = globalThis as any; g.__labRx = (g.__labRx ?? 0) + 1; g.__labHook?.(g.__labRx) }\n        for (const listener of this.inboundStanzaListeners) {\n")
console.log('rs-server: applied')
