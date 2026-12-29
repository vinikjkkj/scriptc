/* lab/cpucore: rest-pace.mts <exe> <out-dir> : CPU and memory of one paced message through the REST app (never edited), against the zapo fake server (Node).
 * One arm = one app process: pair a session, open established chats with 5 contacts (both sides past the pre-key stage), warm, then
 *   idle window (only the client's own keepalives), paced window (send = POST sendText and the contact decrypts it; recv = the contact sends),
 *   silent window. Arms are env switches of the same binary, plus Node. Env: ZAPO_FAKE_SERVER, REST_APPDIR, LAB_GAP, LAB_DIR, LAB_KIND (meas | ctl), REP. */
import { spawn, spawnSync } from 'node:child_process'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { collector, mono } from './stretchlib.mjs'

const exe = process.argv[2]!
const OUT = resolve(process.argv[3] ?? '.')
const FS = resolve(process.env.ZAPO_FAKE_SERVER!)
const imp = (rel: string) => import(pathToFileURL(join(FS, 'src', rel)).href)
const { FakeWaServer } = await imp('api/FakeWaServer')
const { parsePairingQrString } = await imp('protocol/auth/pair-device')
const { bytesToHex } = await imp('transport/util')
const APPDIR = process.env.REST_APPDIR!
const PORT = 18800
const GAP = Number(process.env.LAB_GAP ?? 1000)
const DIR = process.env.LAB_DIR ?? 'send'
const KIND = process.env.LAB_KIND ?? 'group'
const SIZE = Number(process.env.LAB_SIZE ?? 1)
const LATE = process.env.LAB_LATE ?? '0'
const REP = Number(process.env.REP ?? 1)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const within = <T,>(p: Promise<T>, ms: number, what: string): Promise<T> => Promise.race([p, sleep(ms).then(() => { throw new Error(`${what}: not within ${ms} ms`) })]) as Promise<T>

const mysql = createRequire(APPDIR + '/package.json')('mysql2/promise')
const dbcfg = { host: process.env.ZAPO_TEST_MYSQL_HOST ?? '127.0.0.1', port: Number(process.env.ZAPO_TEST_MYSQL_PORT ?? 3306), user: 'root', password: process.env.ZAPO_TEST_MYSQL_PASSWORD ?? '' }

const OFF = { SCR_IDLE_ROM: '0', SCR_IDLE_COLLECT: '0', SCR_HEAP_TRIM_MS: '0', SCR_TEXT_DROP: '0' }
const ENVS: Record<string, Record<string, string>> = { all: {}, gap: { SCR_LAB_QUIET_DROP: '1' }, gap2: { SCR_LAB_QUIET_DROP: '1', SCR_LAB_KEEP_MS: '2000' }, none: OFF, node: {}, gapnc: { SCR_LAB_QUIET_DROP: '1', ZAPO_MYSQL_CLEANUP: '0' }, base: {}, base2: {}, lab: {}, plaint0: { SCR_HEAP_TRIM_MS: '0' } }

async function run(arm: string) {
    const GROUP = SIZE > 1
    const db = `zapo_rp_${arm}`
    const admin = await mysql.createConnection(dbcfg)
    await admin.query(`DROP DATABASE IF EXISTS ${db}`); await admin.query(`CREATE DATABASE ${db}`); await admin.end()
    const server = await FakeWaServer.start({ host: '127.0.0.1', port: 0, path: '/ws/chat',
        sessionKey: ({ clientPayload }: any) => (clientPayload.kind === 'login' ? String(clientPayload.username) : 'pending') })
    server.setAbProps({ hash: '186', refreshSeconds: 92216, refreshId: 186, props: Array.from({ length: 40 }, (_, i) => ({ configCode: 1000 + i, configValue: i % 3 === 0 ? 'on' : 'off' })) })
    let pairing: ((pipeline: any) => void) | null = null
    let loggedIn: ((pipeline: any) => void) | null = null
    server.onAuthenticatedPipeline((pipeline: any) => {
        const p = pipeline.clientPayload
        if (p?.kind === 'registration') { pairing?.(pipeline); pairing = null } else if (p?.kind === 'login') { loggedIn?.(pipeline); loggedIn = null }
    })
    const env: NodeJS.ProcessEnv = { ...process.env, SCR_LAB_STRETCH: '1',
        ZAPO_REST_HOST: '127.0.0.1', ZAPO_REST_PORT: String(PORT), ZAPO_SESSION: 'drive', ZAPO_AUTOCONNECT: '0', ZAPO_REST_ALLOW_SHUTDOWN: '1',
        ZAPO_MYSQL_PORT: String(dbcfg.port), ZAPO_MYSQL_DATABASE: db,
        ZAPO_WS_URL: server.url, ZAPO_WS_CA_PUB: bytesToHex(server.noiseRootCa.publicKey), ZAPO_WS_CA_SERIAL: String(server.noiseRootCa.serial) }
    const app = spawn(process.env.LAB_NODE === '1' ? process.execPath : exe, process.env.LAB_NODE === '1' ? [join(APPDIR, 'zapo-rest-mysql.ts')] : [], { cwd: APPDIR, env, stdio: ['ignore', 'pipe', 'pipe'] })
    const st = collector()
    const q = { hw: 0, full: 0, fullT: 0, resume: [] as number[], closeLines: 0 }
    const pushes: number[] = []
    let floodFrom = 0
    const summary = (why: string) => {
        const before = (t: number) => pushes.filter((x) => x <= t).length
        console.log(`QHW node=${process.env.LAB_NODE ?? '0'} why=${why} appExit=${exited} pushed=${pushes.length} floodS=${((mono() - floodFrom) / 1000).toFixed(1)} highWater=${q.hw} fullCount=${q.full} firstFullAtS=${q.fullT ? ((q.fullT - floodFrom) / 1000).toFixed(2) : '-'} pushedAtFirstFull=${q.fullT ? before(q.fullT) : '-'} resumes=${q.resume.length} firstResumeAtS=${q.resume.length ? ((q.resume[0]! - floodFrom) / 1000).toFixed(2) : '-'}`)
    }
    let listening = false, tail = '', window = ''
    for (const s of [app.stdout, app.stderr]) {
        let part = ''
        s!.on('data', (d: Buffer) => {
            const lines = (part + d.toString()).split('\n'); part = lines.pop()!
            for (const l of lines) {
                if (st.line(l)) continue
                const m = /^QUEUEHW (hw=(\d+)|FULL|closeSocketAndResume).*t=(\d+)/.exec(l)
                if (m) {
                    if (m[2] !== undefined) q.hw = Math.max(q.hw, Number(m[2]))
                    else if (m[1] === 'FULL') { q.full++; q.fullT ||= Number(m[3]) }
                    else q.resume.push(Number(m[3]))
                    continue
                }
                if (/queue is full|resume_socket/.test(l) && q.closeLines++ < 4) console.log(`APPLINE ${l.slice(0, 300)}`)
                tail = (tail + l + '\n').slice(-4000)
                if (l.includes('store    : ready')) listening = true
            }
        })
    }
    let exited: number | string | null = null
    app.on('exit', (c, s) => { exited = c ?? s })
    process.on('uncaughtException', (e) => { setTimeout(() => { summary(`push-failed`); console.log(`APPSTATE node=${process.env.LAB_NODE ?? '0'} exit=${exited} error=${e.message}`); console.log(`APPTAIL ${tail.slice(-3000)}`); if (exited === null) app.kill('SIGTERM'); process.exit(1) }, 3000) })
    const req = async (method: string, path: string, body?: unknown): Promise<any> => {
        const r = await fetch(`http://127.0.0.1:${PORT}${path}`, body === undefined ? { method } : { method, body: JSON.stringify(body), headers: { 'content-type': 'application/json' } })
        const j = JSON.parse(await r.text())
        if (r.status !== 200 || j?.ok !== true) throw new Error(`${method} ${path}: ${r.status} ${JSON.stringify(j).slice(0, 300)}`)
        return j.result
    }
    const until = async (f: () => Promise<boolean> | boolean, ms: number, what: string) => { const t = Date.now(); while (!(await f())) { if (Date.now() - t > ms) throw new Error(`${what}: not within ${ms} ms: ${tail.slice(-1500)}`); await sleep(100) } }
    await until(() => listening || exited !== null, 120000, 'store ready')
    const phone = '5511900000001'
    const reg = new Promise<any>((r) => { pairing = r })
    await req('POST', '/sessions/create?id=s1')
    const registration = await within(reg, 30000, 'registration pipeline')
    const login = new Promise<any>((r) => { loggedIn = r })
    await server.runPairing(registration, { deviceJid: `${phone}:7@s.whatsapp.net` }, async () => {
        let qr: string | null = null
        await until(async () => (qr = (await req('GET', '/s/s1/qr')).qr) != null, 30000, 'qr')
        const p = parsePairingQrString(String(qr).trim())
        return { advSecretKey: p.advSecretKey, identityPublicKey: p.identityPublicKey }
    })
    const pipeline = await within(login, 30000, 'login')
    await until(async () => (await req('GET', '/s/s1/health')).connection.connected === true, 30000, 'connected')
    const received = async () => (await req('GET', '/s/s1/health')).counts.received as number

    const peers: any[] = []
    for (let i = 0; i < 5; i++) peers.push(await server.createFakePeer({ jid: `${'55118'}${String(10000000 + i)}@s.whatsapp.net` }, pipeline))
    let inbound = await received()
    let firstContact = 0, sent = 0
    const lat: number[] = []
    let send = async (i: number, timed: boolean) => {
        const peer = peers[i % 5]
        const got = peer.expectMessage({ timeoutMs: 30000 })
        const t = performance.now()
        await req('POST', '/s/s1/message/sendText', { to: peer.jid, text: `pace ${i}` })
        if (timed) lat.push(performance.now() - t)
        const r: any = await got
        if (r.encType === 'pkmsg') firstContact++
        sent++
    }
    let recv = async (i: number) => { await peers[i % 5].sendConversation(`pace ${i}`); inbound++ }
    // LAB (ram10) KIND=group: one group of 256 members with two devices each; our sends go to the group (the first member decrypts each), eight members send in turn
    const enc: Record<string, number> = {}
    let expectGroup: () => Promise<unknown> = async () => {}
    if (GROUP) {
        // this server keys its state by login (sessionKey): the group, the prekeys and the captured stanzas are the session's
        const session = server.sessionFor(pipeline)
        session.onCapturedStanza((node: any) => {
            if (node.tag !== 'message') return
            const walk = (n: any): void => { if (n.tag === 'enc') enc[n.attrs.type] = (enc[n.attrs.type] ?? 0) + 1; if (Array.isArray(n.content)) n.content.forEach(walk) }
            walk(node)
        })
        const members: any[] = []
        const MEMBERS = SIZE
        for (let i = 0; i < MEMBERS; i++) {
            // no one-time prekey: forced uploads race the app's own and MySQL drops one side (deadlock), losing keys a member had reserved
            const devs = await server.createFakePeerWithDevices({ userJid: `55118${30000000 + i}@s.whatsapp.net`, deviceIds: [0, 1], skipOneTimePreKey: true }, pipeline)
            members.push(devs[0])
        }
        const groupJid = '120363900000000000@g.us'
        session.registries.createFakeGroup({ groupJid, subject: 'Lab Group', participants: members })
        console.log(`GROUP members=${members.length} devices=${members.length * 2}`)
        expectGroup = () => members[0].expectGroupMessage(groupJid, { timeoutMs: 120000, senderJid: `${phone}:7@s.whatsapp.net` })
        send = async (i: number, timed: boolean) => {
            const got = expectGroup()
            const t = performance.now()
            await req('POST', '/s/s1/message/sendText', { to: groupJid, text: `pace ${i}` })
            if (timed) lat.push(performance.now() - t)
            await got
            sent++
        }
        recv = async (i: number) => { await members[1 + (i % 8)].sendGroupConversation(groupJid, `pace ${i}`); inbound++ }
        // each sender's first message carries its sender key: wait for it to be read before that member sends again,
        // or the second one races it ("missing sender key", in both runtimes)
        for (let i = 0; i < 8; i++) { await recv(i); await until(async () => (await received()) >= inbound, 30000, 'sender key received') }
    }
    for (let i = 0; i < 5; i++) { await send(i, false); await recv(i) }
    await until(async () => (await received()) >= inbound, 30000, 'replies received')
    for (let i = 0; i < 20; i++) await (DIR === 'send' ? send(i, false) : recv(i))
    await until(async () => (await received()) >= inbound, 30000, 'warm received')
    await sleep(8000)
    const winS = GAP === 0 ? 40 : GAP >= 5000 ? 120 : GAP >= 1000 ? 80 : 50
    const before = inbound
    let n = 0
    const from = mono()
    floodFrom = from
    const end = performance.now() + winS * 1000
    while (performance.now() < end) {
        await (DIR === 'send' ? send(100 + n, false) : recv(100 + n))
        pushes.push(mono())
        n++
        if (GAP > 0) await sleep(GAP)
    }
    if (DIR === 'recv') await until(async () => (await received()) - before >= n, 60000, 'all received')
    const to = mono()
    await sleep(3000)
    await req('POST', '/s/s1/shutdown').catch(() => {})
    for (let i = 0; i < 240 && exited === null; i++) await sleep(250)
    if (exited === null) app.kill('SIGTERM') // our own child
    await sleep(500)
    await server.stop()
    st.report(`prog=rest size=${SIZE} dir=${DIR} gap=${GAP} late=${LATE} rep=${REP}`, from, to)
    summary('completed')
    console.log(`EXIT ${exited} msgs=${n}`)
    if (exited !== 0 || n === 0) process.exitCode = 1
}
await run('plain')
process.exit(process.exitCode ?? 0)
