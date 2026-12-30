/* lab/cpucore: rest-pace.mts <exe> <out-dir> : CPU and memory of one paced message through the REST app (never edited), against the zapo fake server (Node).
 * One arm = one app process: pair a session, open established chats with 5 contacts (both sides past the pre-key stage), warm, then
 *   idle window (only the client's own keepalives), paced window (send = POST sendText and the contact decrypts it; recv = the contact sends),
 *   silent window. Arms are env switches of the same binary, plus Node. Env: ZAPO_FAKE_SERVER, REST_APPDIR, LAB_GAP, LAB_DIR, LAB_KIND (meas | ctl), REP. */
import { spawn } from 'node:child_process'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { dbmOpen, dbmLine } from './dbm.mjs'
import { cntRead, cntLine, BIN, ARMENV } from './memocnt.mjs'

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
const KIND = process.env.LAB_KIND ?? 'meas'
const REP = Number(process.env.REP ?? 1)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const within = <T,>(p: Promise<T>, ms: number, what: string): Promise<T> => Promise.race([p, sleep(ms).then(() => { throw new Error(`${what}: not within ${ms} ms`) })]) as Promise<T>

const mysql = createRequire(APPDIR + '/package.json')('mysql2/promise')
const dbcfg = { host: process.env.ZAPO_TEST_MYSQL_HOST ?? '127.0.0.1', port: Number(process.env.ZAPO_TEST_MYSQL_PORT ?? 3306), user: 'root', password: process.env.ZAPO_TEST_MYSQL_PASSWORD ?? '' }

const OFF = { SCR_IDLE_ROM: '0', SCR_IDLE_COLLECT: '0', SCR_HEAP_TRIM_MS: '0', SCR_TEXT_DROP: '0' }
const ENVS: Record<string, Record<string, string>> = { all: {}, gap: { SCR_LAB_QUIET_DROP: '1' }, gap2: { SCR_LAB_QUIET_DROP: '1', SCR_LAB_KEEP_MS: '2000' }, none: OFF, node: {} }

/* what the arm in flight holds (our own child and server): an arm that dies is cleaned up and the others still run */
let live: { app?: ReturnType<typeof spawn>; server?: any } = {}
async function run(arm: string) {
    const db = `zapo_rp_${arm}`
    const hits: string[] = []
    const admin = await mysql.createConnection(dbcfg)
    await admin.query(`DROP DATABASE IF EXISTS ${db}`); await admin.query(`CREATE DATABASE ${db}`); await admin.end()
    const server = await FakeWaServer.start({ host: '127.0.0.1', port: 0, path: '/ws/chat',
        sessionKey: ({ clientPayload }: any) => (clientPayload.kind === 'login' ? String(clientPayload.username) : 'pending') })
    server.setAbProps({ hash: '186', refreshSeconds: 92216, refreshId: 186, props: Array.from({ length: 40 }, (_, i) => ({ configCode: 1000 + i, configValue: i % 3 === 0 ? 'on' : 'off' })) })
    live = { server }
    let pairing: ((pipeline: any) => void) | null = null
    let loggedIn: ((pipeline: any) => void) | null = null
    server.onAuthenticatedPipeline((pipeline: any) => {
        const p = pipeline.clientPayload
        if (p?.kind === 'registration') { pairing?.(pipeline); pairing = null } else if (p?.kind === 'login') { loggedIn?.(pipeline); loggedIn = null }
    })
    const env: NodeJS.ProcessEnv = { ...process.env, ...(KIND === 'patch' || KIND === 'proof' ? { ...ARMENV[arm as keyof typeof ARMENV], LAB_CNT: `${OUT}/cnt-${arm}` } : ENVS[arm]), ...(KIND === 'ctl' ? { SCR_LAB_QD_TRACE: '1' } : {}),
        ZAPO_REST_HOST: '127.0.0.1', ZAPO_REST_PORT: String(PORT), ZAPO_SESSION: 'drive', ZAPO_AUTOCONNECT: '0', ZAPO_REST_ALLOW_SHUTDOWN: '1',
        ZAPO_MYSQL_PORT: String(dbcfg.port), ZAPO_MYSQL_DATABASE: db,
        ZAPO_WS_URL: server.url, ZAPO_WS_CA_PUB: bytesToHex(server.noiseRootCa.publicKey), ZAPO_WS_CA_SERIAL: String(server.noiseRootCa.serial) }
    const cmd = arm === 'node' ? [process.execPath, join(APPDIR, 'zapo-rest-mysql.ts')] : [BIN[arm as keyof typeof BIN] ? join(resolve(exe, '..'), `arm-${BIN[arm as keyof typeof BIN]}.bin`) : exe]
    const app = spawn(cmd[0]!, cmd.slice(1), { cwd: APPDIR, env, stdio: ['ignore', 'pipe', 'pipe'] })
    live.app = app
    let listening = false, tail = '', window = ''
    const qd: Record<string, { event: number[]; cluster: number[] }> = {}
    for (const s of [app.stdout, app.stderr]) {
        let part = ''
        s!.on('data', (d: Buffer) => {
            const lines = (part + d.toString()).split('\n'); part = lines.pop()!
            for (const l of lines) {
                if (l.startsWith('LABHIT')) { hits.push(l); continue }
                if (l.startsWith('[qd]')) {
                    const q = /^\[qd\] (event|cluster).* net=(\d+)/.exec(l)
                    if (q && window) (qd[window] ??= { event: [], cluster: [] })[q[1] as 'event' | 'cluster'].push(Number(q[2]))
                    continue
                }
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
    const until = async (f: () => Promise<boolean> | boolean, ms: number, what: string) => { const t = Date.now(); while (!(await f())) { if (Date.now() - t > ms) throw new Error(`${what}: not within ${ms} ms: ${tail.slice(-1500)}`); await sleep(100) } }
    const sample = () => {
        let ns = 0
        for (const t of readdirSync(`/proc/${app.pid}/task`)) { try { ns += Number(readFileSync(`/proc/${app.pid}/task/${t}/schedstat`, 'utf8').split(' ')[0]) } catch {} }
        const status = readFileSync(`/proc/${app.pid}/status`, 'utf8')
        const get = (k: string) => Number(new RegExp(`^${k}:\\s+(\\d+)`, 'm').exec(status)?.[1] ?? NaN)
        return { sched: ns / 1e6, rss: get('VmRSS'), hwm: get('VmHWM') }
    }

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
    for (let i = 0; i < 5; i++) peers.push(await server.createFakePeer({ jid: `55118${String(10000000 + i)}@s.whatsapp.net` }, pipeline))
    let inbound = await received()
    // trace: every syscall that moves bytes or waits, from before the first statement is prepared to the end of the paced window
    let st: ReturnType<typeof spawn> | null = null
    const marks: { s: number; e: number; got: number; warm: boolean }[] = []
    const epoch = () => (performance.timeOrigin + performance.now()) / 1000
    if (KIND === 'trace') {
        st = spawn('strace', ['-f', '-ttt', '-T', '-yy', '-xx', '-s', '131072', '-e', 'trace=write,writev,sendto,sendmsg,read,readv,recvfrom,recvmsg,poll,ppoll,epoll_wait,epoll_pwait,epoll_pwait2', '-o', `${OUT}/strace-${arm}.txt`, '-p', String(app.pid)], { stdio: ['ignore', 'inherit', 'inherit'] })
        await sleep(2000)
    }
    let firstContact = 0, sent = 0
    const lat: number[] = []
    const send = async (i: number, timed: boolean) => {
        const peer = peers[i % 5]
        const got = peer.expectMessage({ timeoutMs: 30000 })
        got.catch(() => {}) // awaited below; a request that fails first must not leave it unhandled
        const t = performance.now(), s = epoch()
        await req('POST', '/s/s1/message/sendText', { to: peer.jid, text: `pace ${i}` })
        const e = epoch()
        if (timed) lat.push(performance.now() - t)
        const r: any = await got
        marks.push({ s, e, got: epoch(), warm: !timed })
        if (r.encType === 'pkmsg') firstContact++
        sent++
    }
    const recv = async (i: number) => { await peers[i % 5].sendConversation(`pace ${i}`); inbound++ }
    for (let i = 0; i < 5; i++) { await send(i, false); await recv(i) }
    await until(async () => (await received()) >= inbound, 30000, 'replies received')
    for (let i = 0; i < 20; i++) await (DIR === 'send' ? send(i, false) : recv(i))
    await until(async () => (await received()) >= inbound, 30000, 'warm received')
    await sleep(15000)

    const idleS = KIND === 'ctl' ? 180 : KIND === 'patch' || KIND === 'proof' ? 1 : 30
    window = 'idle'
    const idle0 = sample()
    await sleep(idleS * 1000)
    const idle1 = sample()

    const winS = KIND === 'patch' ? 150 : KIND === 'proof' ? 30 : KIND === 'ctl' || KIND === 'trace' ? 40 : GAP >= 5000 ? 150 : 120
    firstContact = 0
    const before = inbound
    window = 'pace'
    const dbm = await dbmOpen(mysql)
    const dbA = await dbm.snap()
    const cA = cntRead(`${OUT}/cnt-${arm}`)
    const a = sample()
    const rss: number[] = [a.rss]
    const timer = setInterval(() => { try { rss.push(sample().rss) } catch {} }, 5000)
    const end = performance.now() + winS * 1000
    let n = 0
    while (performance.now() < end) {
        await (DIR === 'send' ? send(100 + n, true) : recv(100 + n))
        n++
        await sleep(GAP)
    }
    clearInterval(timer)
    const b = sample()
    const cB = cntRead(`${OUT}/cnt-${arm}`)
    console.log(dbmLine(arm, dbm.diff(dbA, await dbm.snap(), n), await dbm.tables(db)))
    console.log(cntLine(arm, cA, cB, n))
    await dbm.close()
    if (st) { const done = new Promise((res) => st!.on('exit', res)); st.kill('SIGINT'); await done; writeFileSync(`${OUT}/marks-${arm}.json`, JSON.stringify(marks)) } // our own child
    window = 'after'
    await sleep(2500)
    const quiet = sample().rss
    await sleep(KIND === 'patch' || KIND === 'proof' ? 500 : 57500)
    const after = sample()
    window = ''
    const delivered = DIR === 'recv' ? (await received()) - before : n
    await req('POST', '/s/s1/shutdown').catch(() => {})
    for (let i = 0; i < 240 && exited === null; i++) await sleep(250)
    if (exited === null) app.kill('SIGTERM') // our own child
    await server.stop()

    const q = (x: number) => (lat.length ? [...lat].sort((u, v) => u - v)[Math.min(lat.length - 1, Math.floor(lat.length * x))]!.toFixed(1) : '-')
    const valid = firstContact === 0 && delivered === n && exited === 0
    console.log(`RUN ${arm}: exit=${exited} msgs=${n} delivered=${delivered} first-contact=${firstContact} sched=${(b.sched - a.sched).toFixed(0)}ms per-msg=${((b.sched - a.sched) / n).toFixed(2)}ms rss=${Math.round(rss.reduce((s, x) => s + x, 0) / rss.length)}kB hwm0=${idle0.hwm}kB quiet2s5=${quiet}kB silent=${after.rss}kB peak=${after.hwm}kB p50=${q(0.5)} p99=${q(0.99)} ${valid ? 'VALID' : 'INVALID'}`)
    console.log(`HITS ${arm}: ${hits.join(' | ')}`)
    console.log(`IDLE ${arm}: ${((idle1.sched - idle0.sched) / (idleS / 60)).toFixed(0)} ms/min over ${idleS} s, rss=${idle1.rss}kB`)
    for (const [w, v] of Object.entries(qd)) {
        const big = v.cluster.filter((x) => x >= 128), small = v.cluster.filter((x) => x < 128)
        console.log(`EVENT ${arm} ${w}: msgs=${w === 'pace' ? n : 0} events=${v.event.length} clusters=${v.cluster.length} over128=${big.length} min-over=${big.length ? Math.min(...big) : '-'} max-under=${small.length ? Math.max(...small) : '-'} event-nets=${w === 'pace' ? '-' : v.event.join(',') || '-'}`)
    }
    return { arm, valid, n }
}

/* ctl: the three minutes of keepalives alone and the event counts, in the two keeping arms; meas: every arm, order turned on even reps */
const PATCH = ['base', 'b', 'v', 'b1', 'b1s', 'base2', 'node']
const arms = KIND === 'patch' ? PATCH : KIND === 'proof' ? ['pb1', 'pb1plant', 'pb1s', 'pb1splant'] : KIND === 'trace' ? ['none', 'node'] : KIND === 'ctl' ? ['gap', 'gap2'] : ['all', 'gap', 'gap2', 'none', 'node']
if (process.env.LAB_ONLY) arms.splice(0, arms.length, ...process.env.LAB_ONLY.split(','))
const runs = []
process.on('unhandledRejection', (e) => console.log(`unhandled: ${String(e).slice(0, 200)}`))
for (const a of arms.map((_, i) => arms[(i + REP - 1) % arms.length]!)) {
    try { runs.push(await run(a)) } catch (e) {
        const app = live.app
        if (app && app.exitCode === null && app.signalCode === null) { const gone = new Promise((r) => app.on('exit', r)); app.kill('SIGKILL'); await gone }
        console.log(`RUN ${a}: FAILED exit=${app?.signalCode ?? app?.exitCode} ${String(e).split('\n')[0]!.slice(0, 200)}`)
        await within(Promise.resolve(live.server?.stop()), 10000, 'server stop').catch(() => {})
        runs.push({ arm: a, valid: false, n: 0 })
    }
}
writeFileSync(`${OUT}/runs.json`, JSON.stringify({ gap: GAP, dir: DIR, kind: KIND, rep: REP, runs }, null, 1))
process.exit(runs.every((r) => r.valid) ? 0 : 1)
