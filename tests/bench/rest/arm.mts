/* arm.mts <label> <db> <exe> [args...]  : one scenario arm of the REST app against the zapo fake server (Node, never compiled).
 * Run from the zapo root (tsx tsconfig paths) with ZAPO_FAKE_SERVER, RR_OUT, RR_APPDIR, RR_DBPORT set. Output: $RR_OUT/<label>/{http.json,stanzas.json,exit.json,app.log} */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync, createWriteStream } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const [label, db, exe, ...exeArgs] = process.argv.slice(2)
const OUT = join(process.env.RR_OUT!, label)
mkdirSync(OUT, { recursive: true })
const FS = resolve(process.env.ZAPO_FAKE_SERVER!)
const imp = (rel: string) => import(pathToFileURL(join(FS, 'src', rel)).href)
const { FakeWaServer } = await imp('api/FakeWaServer')
const { parsePairingQrString } = await imp('protocol/auth/pair-device')
const { buildAppStateSyncKeyShareMessage } = await imp('protocol/push/app-state-key-share')
const { bytesToHex } = await imp('transport/util')
const SELF = '5511920387975'
const PORT = Number(process.env.RR_PORT ?? 18800)
const SLOW = Number(process.env.RR_SLOW ?? 1) // callgrind runs ~50x slower: stretches the login wait and the exit wait
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const log = createWriteStream(join(OUT, 'app.log'))
const t0 = Date.now()

const server = await FakeWaServer.start({ host: '127.0.0.1', port: 0, path: '/ws/chat' })
server.setAbProps({ hash: '186', refreshSeconds: 92216, refreshId: 186,
    props: Array.from({ length: 40 }, (_, i) => ({ configCode: 1000 + i, configValue: i % 3 === 0 ? 'on' : 'off' })) })
const stanzas: any[] = []
const strip = (n: any): any => ({ tag: n.tag, attrs: Object.fromEntries(Object.entries(n.attrs ?? {}).sort()),
    content: Array.isArray(n.content) ? n.content.map(strip) : (n.content instanceof Uint8Array ? `bytes(${n.content.length})` : n.content) })
server.onCapturedStanza((n: any) => { try { stanzas.push(strip(n)) } catch { stanzas.push({ err: 'strip' }) } })

let resolveQr!: (s: string) => void
const qrP = new Promise<string>((r) => { resolveQr = r })
let paired = false, loggedIn = false
let resolveLogin!: (p: any) => void
const loginP = new Promise<any>((r) => { resolveLogin = r })
server.onAuthenticatedPipeline(async (pipeline: any) => {
    if (pipeline.clientPayload?.kind === 'registration' && !paired) {
        paired = true
        await server.runPairing(pipeline, { deviceJid: `${SELF}:63@s.whatsapp.net` }, async () => {
            const p = parsePairingQrString((await qrP).trim())
            return { advSecretKey: p.advSecretKey, identityPublicKey: p.identityPublicKey }
        })
        return
    }
    if (pipeline.clientPayload?.kind === 'login' && !loggedIn) { loggedIn = true; resolveLogin(pipeline) }
})

const env: NodeJS.ProcessEnv = { ...process.env,
    ZAPO_REST_HOST: '127.0.0.1', ZAPO_REST_PORT: String(PORT), ZAPO_SESSION: 'drive', ZAPO_AUTOCONNECT: '1',
    ZAPO_REST_ALLOW_SHUTDOWN: '1', ZAPO_MYSQL_PORT: process.env.RR_DBPORT ?? '33306', ZAPO_MYSQL_DATABASE: db,
    ZAPO_WS_URL: server.url, ZAPO_WS_CA_PUB: bytesToHex(server.noiseRootCa.publicKey),
    ZAPO_WS_CA_SERIAL: String(server.noiseRootCa.serial) }
const client = spawn(exe, exeArgs, { cwd: process.env.RR_APPDIR ?? OUT, env, stdio: ['ignore', 'pipe', 'pipe'] })
let buf = ''
const onOut = (d: Buffer) => { const s = d.toString(); log.write(s); buf += s
    let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1)
        const q = l.indexOf('[qr] ')
        if (q >= 0 && !l.includes('ttlMs=') && l.split(',').length >= 5) resolveQr(l.slice(q + 5)) } }
client.stdout.on('data', onOut); client.stderr.on('data', onOut)
client.stderr.on('data', (d) => { for (const l of d.toString().split('\n')) if (l === 'LABWAKE romdrop') labRom++; else if (l === 'LABWAKE textdrop') labText++; else if (l.startsWith('LABCOLLECT') || l.startsWith('LABWAKE')) console.log(l) })
let exited: any = null
let labRom = 0, labText = 0 // lab: drops seen on stderr
const times: any = { spawn: Date.now() - t0 }
client.on('exit', (c, s) => { exited = { code: c, signal: s } })

const results: any[] = []
async function idleAt(n: number) {
    if (!process.env.RR_HS_SIG) return
    const { smapsAt } = await import('../harness/smapsat.mjs' as string)
    try { console.log(`IDLEAT ${n} ${smapsAt(client.pid, process.env.RR_SMAPS_EXE!)}`) } catch (e) { console.log(String(e)) }
    const hs = exeArgs.some((a) => a.startsWith('LD_PRELOAD='))
    if (hs) { client.kill('SIGUSR2'); await sleep(3000) }
    client.kill('SIGURG'); await sleep(2000)
    try { console.log(`IDLEAT_COLLECTED ${n} ${smapsAt(client.pid, process.env.RR_SMAPS_EXE!)}`) } catch (e) { console.log(String(e)) }
    if (hs) { client.kill('SIGUSR2'); await sleep(3000) }
}
async function req(method: string, path: string, body?: any) {
    const o: any = { method, headers: {} }
    if (body !== undefined) { o.body = typeof body === 'string' ? body : JSON.stringify(body); o.headers['content-type'] = 'application/json' }
    const rec: any = { method, path, body }
    try {
        const r = await fetch(`http://127.0.0.1:${PORT}${path}`, o)
        rec.status = r.status
        rec.headers = Object.fromEntries([...r.headers.entries()].sort())
        rec.body_resp = await r.text()
    } catch (e) { rec.error = String(e) }
    results.push(rec); return rec
}
try {
    const pipeline = await Promise.race([loginP, sleep(60000 * SLOW).then(() => { throw new Error('no login in ' + 60 * SLOW + 's') })])
    times.login = Date.now() - t0
    const self = await server.createFakePeer({ jid: `${SELF}@s.whatsapp.net` }, pipeline)
    const keys = Array.from({ length: 3 }, (_, i) => ({ keyId: new Uint8Array(16).fill(i + 1), keyData: new Uint8Array(32).fill(i + 9),
        fingerprint: { rawId: 0, currentIndex: 0, deviceIndexes: [] as number[] }, timestamp: 1700000000000 }))
    for (const k of keys) server.registerAppStateSyncKey(k.keyId, k.keyData)
    await self.sendMessage(buildAppStateSyncKeyShareMessage({ keys } as any))
    times.keyShareSent = Date.now() - t0
    await sleep(3000)
    await idleAt(1) // lab: connected and idle, before the requests
    for (let c = 1; c <= 2; c++) {
        await self.sendHistorySync({ chunkOrder: c, progress: c * 50, conversations: Array.from({ length: 3 }, (_, i) => ({
            id: `55119${100000 + c * 1000 + i}@s.whatsapp.net`, name: `Contact ${c}-${i}`, unreadCount: i,
            messages: Array.from({ length: 3 }, (_, m) => ({ id: `3A${c}${i}${m}`.padEnd(20, 'F'), fromMe: m % 2 === 0,
                timestamp: 1700000000 + c * 1000 + i * 10 + m, message: { conversation: `hello c${c} i${i} m${m}` } })) })) as any })
        await sleep(500)
    }
    await sleep(4000)
    await self.sendConversation('live message one')
    await self.sendConversation('live message two')
    await sleep(3000)
    const GETS = ['/health', '/sessions', '/sessions/rows', '/sessions/connection', '/s/drive/state', '/store/threads', '/store/tables', '/store/counts',
        '/store/contacts', '/events', '/messages', '/credentials', '/clockSkewMs', '/auth/getState',
        '/store/thread?jid=55119101000@s.whatsapp.net', '/store/messages?thread=55119101000@s.whatsapp.net', '/store/messages?thread=55119101000@s.whatsapp.net&limit=2', '/store/message?id=3A100FFFFFFFFFFFFFFF', '/store/contact?jid=5511920387975@s.whatsapp.net', '/store/threads?limit=2', '/sessions/rows?id=drive',
        '/events?type=history_sync_chunk', '/events?since=3', '/nonexistent', '/s/bad%20id/state', '/s/nosuch/state', '/qr',
        '/chat/sync']
    if (process.env.RR_SIGUSR1) { client.kill('SIGUSR1'); await sleep(500) } // layout profile: start the steady-state epoch where the HTTP requests begin
    times.firstGet = Date.now() - t0
    for (const g of GETS) await req('GET', g)
    await req('POST', '/message/sendText', { to: `${SELF}@s.whatsapp.net`, text: 'rest hello' })
    await req('POST', '/message/sendText', { to: '5511933334444@s.whatsapp.net', text: 'to another' })
    await req('POST', '/message/sendText', {})
    await req('POST', '/message/react', { to: `${SELF}@s.whatsapp.net`, targetRemoteJid: '55119101000@s.whatsapp.net', targetId: '3A100'.padEnd(20,'F'), emoji: 'x' })
    await req('POST', '/to?to=x&emoji=%F0%9F%91%8D')
    await req('POST', '/message/react', { to: `${SELF}@s.whatsapp.net`, targetRemoteJid: '55119101000@s.whatsapp.net', targetId: '3A100'.padEnd(20,'F'), emoji: '\u{1F44D}' })
    await req('POST', '/chat/setChatPin', { chatJid: '55119101000@s.whatsapp.net', pinned: true })
    await req('POST', '/presence/send', { type: 'available' })
    await req('POST', '/sessions/create?id=second')
    await req('GET', '/sessions')
    await req('POST', '/sessions/remove?id=second')
    await req('POST', '/x', 'not json at all')
    await sleep(2000)
    for (const g of ['/store/messages?thread=55119101000@s.whatsapp.net', '/store/threads', '/store/counts', '/events']) await req('GET', g)
    await sleep(3000); await idleAt(2) // lab: idle after all the requests
    if (process.env.ZAPO_BENCH_WAKE === '1') { // lab: idle windows of the connected app
        const { sample } = await import('../harness/wakesample.mjs' as string)
        for (const [every, secs] of [[0, 60], [500, 30], [5000, 60], [60000, 180]]) {
            await sleep(15000)
            client.kill('SIGURG'); await sleep(50)
            console.log(`LABWIN begin ${every}`); labRom = 0; labText = 0
            const stop = sample(client.pid)
            const end = Date.now() + secs * 1000
            let n = 0
            if (every === 0) await sleep(secs * 1000)
            else while (Date.now() < end) { await req('POST', '/message/sendText', { to: `${SELF}@s.whatsapp.net`, text: 'sparse' }); n++; await sleep(every) }
            const line = stop()
            client.kill('SIGURG'); await sleep(200)
            console.log(`LABWIN end ${every} sends=${n} ${line} rom=${labRom} text=${labText}`)
        }
        for (const cache of [...Array(30).fill('warm'), ...Array(30).fill('evicted')]) {
            if (cache === 'evicted') console.log('LABEVICT')
            await sleep(4000)
            const send = () => req('POST', '/message/sendText', { to: `${SELF}@s.whatsapp.net`, text: 'first' })
            const t0 = process.hrtime.bigint()
            await send()
            const t1 = process.hrtime.bigint()
            await send()
            console.log(`LABLAT cache=${cache} first_us=${(t1 - t0) / 1000n} second_us=${(process.hrtime.bigint() - t1) / 1000n}`)
        }
        { // lab: the container squeezed while the app is idle
            const { cgSnap } = await import('../harness/wakesample.mjs' as string)
            const { execSync } = await import('node:child_process')
            const set = (f: string, v: string) => { try { execSync(`echo ${v} | sudo tee ${process.env.LAB_CG}/${f} >/dev/null`) } catch {} }
            await sleep(15000)
            console.log(`LABPRESS before ${cgSnap(client.pid)}`)
            set('memory.swap.max', '0')
            for (const mb of [16, 12]) { set('memory.high', `${mb}M`); await sleep(5000); console.log(`LABPRESS high=${mb}M ${cgSnap(client.pid)}`) }
            set('memory.high', 'max')
        }
    }
    await req('POST', '/s/drive/shutdown')
} catch (e) { results.push({ driverError: String(e) }) }
for (let i = 0; i < 40 * SLOW && exited === null; i++) await sleep(250)
if (exited === null) { results.push({ note: 'app did not exit after shutdown; killing by pid', pid: client.pid }); client.kill('SIGTERM'); await sleep(1000) }
writeFileSync(join(OUT, 'http.json'), JSON.stringify(results, null, 1))
writeFileSync(join(OUT, 'stanzas.json'), JSON.stringify(stanzas, null, 1))
times.end = Date.now() - t0
writeFileSync(join(OUT, 'times.json'), JSON.stringify(times))
writeFileSync(join(OUT, 'exit.json'), JSON.stringify({ exited, ms: Date.now() - t0 }))
await server.stop(); log.end()
console.log(label, 'done', JSON.stringify(exited), results.length, 'requests', stanzas.length, 'stanzas')
process.exit(0)
