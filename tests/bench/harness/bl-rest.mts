/* lab/backlogcore: bl-rest.mts <unused> <out-dir> : CPU (and instructions) a frame of the REST app draining a bounded 1:1 backlog, fixed frames, binaries base | a.
 * Runs LAB_ARMS in the order given, one app process per entry, all on one machine. An arm ending in -cg runs under callgrind, instrumented over the measured window only. */
import { spawn, spawnSync } from 'node:child_process'
import { copyFileSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { sample } from './flood-lib.mjs'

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
const SIZE = Number(process.env.LAB_SIZE ?? 1)
const W = Number(process.env.LAB_BACKLOG ?? 500)
// codec arms: a fixed number of frames in every arm, the first WARM of them not measured
const WARM = Number(process.env.LAB_WARM_FRAMES ?? 4000), N = Number(process.env.LAB_N ?? 16000)
/* typecount: LAB_ARMS entries are backlog | pace-send | pace-recv; TC=1 the counting binary (dumps kept at the window's ends), TC=0 the plain one under perf */
const TC = process.env.TC === '1', PACED = Number(process.env.LAB_PACE_N ?? 120)
const BINS: Record<string, string> = { base: process.env.BASE_BIN!, base2: process.env.BASE_BIN!, a: process.env.A_BIN! }
const REP = Number(process.env.REP ?? 1)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const SLOW = process.env.LAB_ARMS!.includes('-cg') ? 20 : 1
const within = <T,>(p: Promise<T>, ms: number, what: string): Promise<T> => Promise.race([p, sleep(ms * SLOW).then(() => { throw new Error(`${what}: not within ${ms * SLOW} ms`) })]) as Promise<T>

const mysql = createRequire(APPDIR + '/package.json')('mysql2/promise')
const dbcfg = { host: process.env.ZAPO_TEST_MYSQL_HOST ?? '127.0.0.1', port: Number(process.env.ZAPO_TEST_MYSQL_PORT ?? 3306), user: 'root', password: process.env.ZAPO_TEST_MYSQL_PASSWORD ?? '' }

const OFF = { SCR_IDLE_ROM: '0', SCR_IDLE_COLLECT: '0', SCR_HEAP_TRIM_MS: '0', SCR_TEXT_DROP: '0' }
const ENVS: Record<string, Record<string, string>> = { all: {}, gap: { SCR_LAB_QUIET_DROP: '1' }, gap2: { SCR_LAB_QUIET_DROP: '1', SCR_LAB_KEEP_MS: '2000' }, none: OFF, node: {}, gapnc: { SCR_LAB_QUIET_DROP: '1', ZAPO_MYSQL_CLEANUP: '0' }, base: {}, base2: {}, lab: {}, plaint0: { SCR_HEAP_TRIM_MS: '0' } }

async function run(arm: string) {
    const GROUP = SIZE > 1
    const cg = false, bin = process.env.BIN!, pace = arm.startsWith('pace-'), dir = arm.slice(5), tcOut = `${OUT}/tc-${arm}.txt`
    const cgOut = `${OUT}/callgrind.${arm}.${REP}`
    const node = arm.startsWith('node'), perfArm = arm.endsWith('-perf')
    const db = `zapo_tc_${arm.replace('-', '_')}`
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
    const env: NodeJS.ProcessEnv = { ...process.env, ...(TC ? { SCR_TC_OUT: tcOut } : {}), ...(arm === 'ours-stat' ? { SCR_TEXT_DROP_STAT: '1', SCR_HEAP_TRIM_STAT: '1' } : {}),
        ZAPO_REST_HOST: '127.0.0.1', ZAPO_REST_PORT: String(PORT), ZAPO_SESSION: 'drive', ZAPO_AUTOCONNECT: '0', ZAPO_REST_ALLOW_SHUTDOWN: '1',
        ZAPO_MYSQL_PORT: String(dbcfg.port), ZAPO_MYSQL_DATABASE: db,
        ZAPO_WS_URL: server.url, ZAPO_WS_CA_PUB: bytesToHex(server.noiseRootCa.publicKey), ZAPO_WS_CA_SERIAL: String(server.noiseRootCa.serial) }
    const app = node ? spawn(process.execPath, [...(perfArm ? ['--perf-basic-prof', '--interpreted-frames-native-stack'] : []), join(APPDIR, 'zapo-rest-mysql.ts')], { cwd: APPDIR, env, stdio: ['ignore', 'pipe', 'pipe'] }) : spawn(cg ? 'valgrind' : bin, cg ? ['--tool=callgrind', '--instr-atstart=no', `--callgrind-out-file=${cgOut}`, bin] : [], { cwd: APPDIR, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let perf: any = null
    const mark = async (end: boolean) => {
        if (TC) { await sleep(2200); try { copyFileSync(tcOut, `${tcOut}.${end ? 'end' : 'start'}`) } catch (e: any) { console.log(`[tc] snapshot ${end ? 'end' : 'start'}: ${e.message}; dir=${readdirSync(OUT).join(' ')}`) } }
        else if (!end) { perf = spawn('perf', ['record', '-F', '1999', '-p', String(app.pid), '-o', `${OUT}/perf-${arm}.data`], { stdio: 'ignore' }); await sleep(500) }
        else { const done = new Promise((r) => perf.on('exit', r)); perf.kill('SIGINT'); await done }
    }
    let full = 0, drops = 0, flooding = false
    const tags: Record<string, number> = {}
    const encCounts = (): Record<string, number> => ({ ...((globalThis as any).__labEnc ?? {}) })
    let listening = false, tail = '', window = ''
    for (const s of [app.stdout, app.stderr]) {
        let part = ''
        s!.on('data', (d: Buffer) => {
            const lines = (part + d.toString()).split('\n'); part = lines.pop()!
            for (const l of lines) {
                if (flooding && l.startsWith('[') && !l.startsWith('[lib')) { const k = l.split(' ').slice(0, 2).join(' ').slice(0, 40); tags[k] = (tags[k] ?? 0) + 1 }
                if (l.startsWith('[tc]')) console.log(l)
                if (l.startsWith('[textdrop]')) { if (flooding && l.startsWith('[textdrop] drop')) drops++; continue }
                if (/frame handler queue is full/.test(l)) full++
                tail = (tail + l + '\n').slice(-4000)
                if (l.includes('store    : ready')) listening = true
            }
        })
    }
    let exited: number | string | null = null
    app.on('exit', (c, s) => { exited = c ?? s })
    const req = async (method: string, path: string, body?: unknown): Promise<any> => {
        const r = await fetch(`http://127.0.0.1:${PORT}${path}`, body === undefined ? { method } : { method, body: JSON.stringify(body), headers: { 'content-type': 'application/json' } })
        const j = JSON.parse(await r.text())
        if (r.status !== 200 || j?.ok !== true) throw new Error(`${method} ${path}: ${r.status} ${JSON.stringify(j).slice(0, 300)}`)
        return j.result
    }
    const until = async (f: () => Promise<boolean> | boolean, ms: number, what: string) => { const t = Date.now(); while (!(await f())) { if (Date.now() - t > ms * SLOW) throw new Error(`${what}: not within ${ms} ms: ${tail.slice(-1500)}`); await sleep(100) } }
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
        const got = peer.expectMessage({ timeoutMs: 30000 * SLOW })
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
    for (let i = 0; i < 20; i++) await recv(i)
    await until(async () => (await received()) >= inbound, 30000, 'warm received')
    await sleep(3000)
    // the app's receipts are what it has handled: counted by the server, nothing is asked of the app during the flood
    let rx = 0, closed = ''
    server.sessionFor(pipeline).onCapturedStanza((n: any) => { if (flooding && n.tag === 'receipt') rx++ })
    const before = await received()
    let pushed = 0, blocked = 0
    flooding = true
    const enc0 = encCounts()
    const total = WARM + N
    let first: any = null, firstRx = 0, last: any = null, lastRx = 0
    let marked = false
    const note = async () => { if (!marked && rx >= WARM) { marked = true; await mark(false); first = sample(app.pid!); firstRx = rx } }
    try {
        if (!pace) {
            while (pushed < total) {
                await note()
                if (pushed - rx >= W) { const s = performance.now(); await sleep(2); blocked += performance.now() - s; continue }
                await recv(pushed)
                pushed++
                await new Promise((r) => setImmediate(r))
            }
            const until2 = performance.now() + 600000
            while (rx < total && performance.now() < until2 && exited === null) { await note(); await sleep(2) }
            last = sample(app.pid!); lastRx = rx
            await mark(true)
            if (rx < total) closed = `only ${rx} of ${total} receipts`
        } else {
            await sleep(5000)
            firstContact = 0; await mark(false); first = sample(app.pid!)
            const t0 = performance.now()
            for (let i = 0; i < PACED; i++) {
                const t = performance.now()
                if (dir === 'send') await send(100 + i, true); else { await recv(100 + i); pushed++ }
                await sleep(Math.max(0, 1000 - (performance.now() - t)))
            }
            await sleep(2000)
            last = sample(app.pid!); await mark(true)
            if (dir === 'recv') await until(async () => (await received()) - before >= pushed, 60000, 'all handled')
            const q = [...lat].sort((a, b) => a - b)
            console.log(`PACE ${arm} msgs=${PACED} wall-s=${((performance.now() - t0) / 1000).toFixed(1)} cpu-ms-per-msg=${((last.cpu - first.cpu) / PACED).toFixed(2)} send-p50=${q[q.length >> 1]?.toFixed(1) ?? '-'} send-max=${q.at(-1)?.toFixed(1) ?? '-'} first-contact=${firstContact}`)
        }
    } catch (e: any) { closed = e.message }
    let m: any = null
    if (!pace && first !== null && last !== null) {
        const frames = lastRx - firstRx, wall = last.at - first.at
        m = { frames, cpuMsFrame: (last.cpu - first.cpu) / frames, perS: frames / wall * 1000, core: (last.cpu - first.cpu) / wall, minfltPerFrame: (last.minflt - first.minflt) / frames, peakKb: last.hwm }
    }
    if (!closed) { try { await until(async () => (await received()) - before >= pushed, 60000, 'all handled') } catch (e: any) { closed = e.message.slice(0, 160) } }
    const handled = (await received().catch(() => before)) - before
    flooding = false
    const encIn: Record<string, number> = {}
    for (const [k, v] of Object.entries(encCounts())) if (v > (enc0[k] ?? 0)) encIn[k] = v - (enc0[k] ?? 0)
    await req('POST', '/s/s1/shutdown').catch(() => {})
    for (let i = 0; i < 120 * SLOW && exited === null; i++) await sleep(250)
    if (exited === null) app.kill('SIGTERM') // our own child
    await server.stop().catch(() => {})
    const ok = !closed && full === 0 && (pace ? (dir === 'send' || handled === pushed) && firstContact === 0 : m !== null && handled === total && rx === total && encIn.recv_msg === total)
    if (cg && m) {
        let ir = 0
        const own: Record<string, number> = {}
        for (const f of readdirSync(OUT).filter((x) => x.startsWith(`callgrind.${arm}.${REP}`))) {
            for (const l of readFileSync(join(OUT, f), 'utf8').split('\n')) if (l.startsWith('totals:')) ir += Number(l.split(/\s+/)[1])
            const a = spawnSync('callgrind_annotate', ['--threshold=100', join(OUT, f)], { encoding: 'utf8', maxBuffer: 1 << 28 })
            for (const l of (a.stdout ?? '').split('\n')) {
                const r = /^\s*([\d,]+) \([^)]*\)\s+.*?:(scr_dyn_obj_\w+|scr_dyn_proto\w*|proto_\w+)\b/.exec(l)
                if (r) own[r[2]!] = (own[r[2]!] ?? 0) + Number(r[1]!.replace(/,/g, ''))
            }
        }
        m.irFrame = ir / m.frames
        m.ownIrFrame = Object.fromEntries(Object.entries(own).map(([k, v]) => [k, Math.round(v / m.frames)]))
    }
    console.log('F ' + JSON.stringify({ program: 'rest', size: SIZE, backlog: W, rep: REP, arm, ok, exited, rx: handled, receipts: rx, pushed, blockedMs: blocked, queueFull: full, closed, drops: arm === 'ours-stat' ? drops : null, enc: encIn, ...(arm === 'ours-stat' ? { tags } : {}), ...(m ?? {}) }))
    if (!ok) { process.exitCode = 1; console.log(`INVALID arm=${arm} tail=${tail.slice(-800).replace(/\n/g, ' | ')}`); if (!perfArm) process.exitCode = 1 }
}
process.on('uncaughtException', (e) => { console.log(`UNCAUGHT ${e.message.slice(0, 200)}`) })
for (const a of process.env.LAB_ARMS!.split(',')) await run(a)
process.exit(process.exitCode ?? 0)
