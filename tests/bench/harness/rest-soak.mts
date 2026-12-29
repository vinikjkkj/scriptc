/* lab/wsagent: rest-soak.mts <exe|NODE> [C <out-dir>] (C: the owners build under heapsite, forced collection and dump at every quiet point) : the long life of the REST app (never edited) with many sessions, against the zapo fake server (Node).
 * One cycle: create 3 sessions and pair them, 1:1 and group messages both ways through the routes, one server-side drop with reconnect, open and close one
 * event subscriber, disconnect one, delete one; the two sessions of cycle c-SOAK_KEEP are deleted too, so the living sessions are constant. Then a quiet point.
 * Env: ZAPO_FAKE_SERVER, SOAK_APPDIR, SOAK_DB, SOAK_CYCLES, SOAK_QUIET_MS, SOAK_KEEP, SOAK_PLANT=object|fd.
 * Positive controls, the app being unedited: object = one session per cycle that should be deleted is kept (live memory per cycle);
 * fd = one event subscriber per cycle on the default session is never closed (one descriptor per cycle in the app). Both must be reported.
 * After the last cycle: the disconnected sessions are deleted, then the connected ones, with a quiet point after each (what one of each costs). */
import { spawn, spawnSync } from 'node:child_process'
import { readFileSync, readdirSync, readlinkSync, createWriteStream, existsSync, writeFileSync, openSync, readSync, closeSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import diagnostics from 'node:diagnostics_channel'

const exe = process.argv[2]!
const arm = exe === 'NODE' ? 'N' : process.argv[3] === 'C' ? 'C' : 'A'
const OUT = resolve(process.argv[4] ?? '.')
const PLANT = process.env.SOAK_PLANT ?? ''
/* SOAK_PROBE=n: n requests of each (route, silence) class after the cycles, shuffled by a fixed seed. SOAK_TRACE=file: the app runs under strace and only a few requests are sent. */
const PROBE = Number(process.env.SOAK_PROBE ?? 0)
const TRACE = process.env.SOAK_TRACE ?? ''
const FS = resolve(process.env.ZAPO_FAKE_SERVER!)
const imp = (rel: string) => import(pathToFileURL(join(FS, 'src', rel)).href)
const { FakeWaServer } = await imp('api/FakeWaServer')
const { parsePairingQrString } = await imp('protocol/auth/pair-device')
const { bytesToHex } = await imp('transport/util')
const APPDIR = process.env.SOAK_APPDIR!
const PORT = 18800
const CYCLES = Number(process.env.SOAK_CYCLES ?? 5)
const QUIET = Number(process.env.SOAK_QUIET_MS ?? 20000)
const KEEP = Number(process.env.SOAK_KEEP ?? 4)
const DB = process.env.SOAK_DB ?? `zapo_soak_${arm.toLowerCase()}`
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const errors: string[] = []
const fail = (s: string) => { errors.push(s); console.log(`SOAKERR arm=${arm} ${s}`) }
const within = <T,>(p: Promise<T>, ms: number, what: string): Promise<T> => Promise.race([p, sleep(ms).then(() => { throw new Error(`${what}: not within ${ms} ms`) })]) as Promise<T>

const mysql = createRequire(APPDIR + '/package.json')('mysql2/promise')
const dbcfg = { host: process.env.ZAPO_TEST_MYSQL_HOST ?? '127.0.0.1', port: Number(process.env.ZAPO_TEST_MYSQL_PORT ?? 3306), user: 'root', password: process.env.ZAPO_TEST_MYSQL_PASSWORD ?? '' }
const admin = await mysql.createConnection(dbcfg)
await admin.query(`DROP DATABASE IF EXISTS ${DB}`); await admin.query(`CREATE DATABASE ${DB}`)

const server = await FakeWaServer.start({ host: '127.0.0.1', port: 0, path: '/ws/chat',
    sessionKey: ({ clientPayload }: any) => (clientPayload.kind === 'login' ? String(clientPayload.username) : 'pending') })
server.setAbProps({ hash: '186', refreshSeconds: 92216, refreshId: 186, props: Array.from({ length: 40 }, (_, i) => ({ configCode: 1000 + i, configValue: i % 3 === 0 ? 'on' : 'off' })) })
let pairing: ((pipeline: any) => void) | null = null
const logins = new Map<string, any>()
const loginWaiters = new Map<string, (p: any) => void>()
server.onAuthenticatedPipeline((pipeline: any) => {
    const p = pipeline.clientPayload
    if (p?.kind === 'registration') { const f = pairing; pairing = null; if (f) f(pipeline); return }
    if (p?.kind === 'login') { const k = String(p.username); logins.set(k, pipeline); const w = loginWaiters.get(k); if (w) { loginWaiters.delete(k); w(pipeline) } }
})
const nextLogin = (phone: string) => new Promise<any>((r) => loginWaiters.set(phone, r))

const env: NodeJS.ProcessEnv = { ...process.env, ZAPO_REST_HOST: '127.0.0.1', ZAPO_REST_PORT: String(PORT), ZAPO_SESSION: 'drive', ZAPO_AUTOCONNECT: '0',
    ZAPO_REST_ALLOW_SHUTDOWN: '1', ZAPO_MYSQL_PORT: String(dbcfg.port), ZAPO_MYSQL_DATABASE: DB,
    ZAPO_WS_URL: server.url, ZAPO_WS_CA_PUB: bytesToHex(server.noiseRootCa.publicKey), ZAPO_WS_CA_SERIAL: String(server.noiseRootCa.serial) }
const nodePre = `${OUT}/soak-node-preload.mjs`
writeFileSync(nodePre, "process.on('SIGUSR2', () => { gc(); gc(); const m = process.memoryUsage(); process.stdout.write('LIFENODE heap=' + m.heapUsed + ' ext=' + (m.external + m.arrayBuffers) + ' res=' + process.getActiveResourcesInfo().join(',') + '\\n') })\n")
const dumpBase = `${OUT}/soak-owners.txt`
const cmd = arm === 'N' ? [process.execPath, '--expose-gc', '--import', pathToFileURL(nodePre).href, join(APPDIR, 'zapo-rest-mysql.ts')] : [exe]
if (arm === 'C') Object.assign(env, { LD_PRELOAD: process.env.SOAK_HEAPSITE!, HS_ONLY: exe.split('/').pop()!, HS_OUT: dumpBase, HS_SIG: '1', SCR_CYCLE_ARENA: '0', SCR_LAB_COLLECT: '1' })
if (TRACE) cmd.unshift('strace', '-f', '-yy', '-tt', '-s', '48', '-e', 'trace=bind,listen,accept,accept4,setsockopt,write,writev,sendto,sendmsg,read,recvfrom,recvmsg,epoll_wait,epoll_pwait,close', '-o', TRACE)
const app = spawn(cmd[0]!, cmd.slice(1), { cwd: APPDIR, env, stdio: ['ignore', 'pipe', 'pipe'] })
const appLog = createWriteStream(`soak-app-${arm}.log`)
let listening = false, tail = ''
let nodeLine = '', collected = ''
let parks: string[] = []
for (const s of [app.stdout, app.stderr]) {
    let part = ''
    s!.on('data', (d: Buffer) => {
        const lines = (part + d.toString()).split('\n'); part = lines.pop()!
        for (const l of lines) {
            if (l.startsWith('LIFENODE ')) nodeLine = l
            else if (l.startsWith('LABCOLLECT done')) collected = l
            else if (l.startsWith('LABPARK ')) parks.push(l)
            else if (!l.startsWith('LABCOLLECT ')) { appLog.write(l + '\n'); tail = (tail + l + '\n').slice(-6000); if (l.includes('store    : ready')) listening = true }
        }
    })
}
let exited: number | string | null = null
app.on('exit', (c, s) => { exited = c ?? s })

let lat: number[] = []
let requests = 0
/* every counted request: its route, its time, and the silence before it (since the previous request of any kind ended) */
const times: { route: string; ms: number; pause: number }[] = []
let lastEnd = performance.now()
function latencies(): void {
    const q = (v: number[], x: number) => v.sort((a, b) => a - b)[Math.min(v.length - 1, Math.floor(v.length * x))]!.toFixed(1)
    const groups = new Map<string, number[]>()
    const add = (k: string, ms: number) => { let v = groups.get(k); if (!v) groups.set(k, (v = [])); v.push(ms) }
    for (const t of times) {
        const pause = t.pause < 100 ? '<0.1s' : t.pause < 1000 ? '0.1-1s' : t.pause < 5000 ? '1-5s' : '>5s'
        add(`route=${t.route} pause=all`, t.ms); add(`route=${t.route} pause=${pause}`, t.ms); add(`route=* pause=${pause}`, t.ms)
    }
    for (const [k, v] of [...groups].sort()) console.log(`SOAKLAT arm=${arm} ${k} n=${v.length} p50=${q(v, 0.5)} p99=${q(v, 0.99)}`)
}
/* poll: a readiness question, repeated until it holds; only the others are counted and timed, so both arms count the same requests */
async function req(method: string, path: string, body?: unknown, poll = false, want = 200): Promise<any> {
    const t = performance.now()
    const pause = t - lastEnd
    const r = await fetch(`http://127.0.0.1:${PORT}${path}`, body === undefined ? { method } : { method, body: JSON.stringify(body), headers: { 'content-type': 'application/json' } })
    const text = await r.text()
    lastEnd = performance.now()
    if (!poll) { lat.push(lastEnd - t); requests++; times.push({ route: path.split('?')[0]!.replace(/^\/s\/[^/]+/, '/s/:id'), ms: lastEnd - t, pause }) }
    if (r.status !== want) throw new Error(`${method} ${path}: status ${r.status} ${text.slice(0, 300)}`)
    /* the app answers {ok, result}: the route's own value is inside */
    const j = JSON.parse(text)
    if (j?.ok !== true || !('result' in j)) throw new Error(`${method} ${path}: not an {ok, result} answer: ${text.slice(0, 200)}`)
    return j.result
}
const until = async (f: () => Promise<boolean> | boolean, ms: number, what: string) => { const t = Date.now(); while (!(await f())) { if (Date.now() - t > ms) throw new Error(`${what}: not within ${ms} ms`); await sleep(100) } }

interface S { id: string; phone: string; sent: number; got: number }
let serial = 0, peerSerial = 0
let inbound = 0, outbound = 0
async function createSession(id: string): Promise<S> {
    const phone = String(5511900000000 + ++serial)
    const reg = new Promise<any>((r) => { pairing = r })
    await req('POST', `/sessions/create?id=${id}`)
    const pipeline = await within(reg, 30000, `${id} registration pipeline`)
    const login = nextLogin(phone)
    await server.runPairing(pipeline, { deviceJid: `${phone}:${7}@s.whatsapp.net` }, async () => {
        let qr: string | null = null
        await until(async () => (qr = (await req('GET', `/s/${id}/qr`, undefined, true)).qr) != null, 30000, `${id} qr`)
        const p = parsePairingQrString(String(qr).trim())
        return { advSecretKey: p.advSecretKey, identityPublicKey: p.identityPublicKey }
    })
    await within(login, 30000, `${id} login`)
    await until(async () => (await req('GET', `/s/${id}/health`, undefined, true)).connection.connected === true, 30000, `${id} connected`)
    return { id, phone, sent: 0, got: 0 }
}
/* two peers and a group on the session's current connection: 1:1 and group, both directions, each one waited for */
async function talk(s: S): Promise<void> {
    const pipeline = logins.get(s.phone)
    const peers = []
    for (let i = 0; i < 2; i++) peers.push(await server.createFakePeer({ jid: `55118${String(10000000 + ++peerSerial)}@s.whatsapp.net` }, pipeline))
    const groupJid = `12036300${String(1000000000 + ++peerSerial)}@g.us`
    server.sessionFor(pipeline).registries.createFakeGroup({ groupJid, subject: `g${peerSerial}`, participants: peers })
    const before = (await req('GET', `/s/${s.id}/health`)).counts.received
    for (let i = 0; i < 3; i++) await peers[0].sendConversation(`in ${s.id} ${i}`)
    await peers[1].sendGroupConversation(groupJid, `gin ${s.id}`)
    await until(async () => (await req('GET', `/s/${s.id}/health`, undefined, true)).counts.received >= before + 4, 30000, `${s.id} received 4`)
    inbound += 4
    for (let i = 0; i < 3; i++) {
        const got = peers[0].expectMessage({ timeoutMs: 30000 })
        await req('POST', `/s/${s.id}/message/sendText`, { to: peers[0].jid, text: `out ${s.id} ${i}` })
        await got
        outbound++
    }
    const gotGroup = peers[1].expectGroupMessage(groupJid, { timeoutMs: 30000, senderJid: `${s.phone}@s.whatsapp.net` })
    await req('POST', `/s/${s.id}/message/sendText`, { to: groupJid, text: `gout ${s.id}` })
    await gotGroup
    outbound++
}
async function subscriber(s: S): Promise<void> {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/s/${s.id}/events/ws?since=0`)
    let frames = 0
    await within(new Promise<void>((res, rej) => {
        ws.onmessage = (e) => { const m = JSON.parse(String(e.data)); if (typeof m.seq === 'number') ws.send(JSON.stringify({ ack: m.seq })); if (++frames === 5) res() }
        ws.onerror = () => rej(new Error('subscriber error'))
    }), 20000, `${s.id} subscriber frames`)
    const closed = new Promise<void>((res) => { ws.onclose = () => res() })
    ws.close()
    await within(closed, 10000, `${s.id} subscriber close`)
}

let planted = 0
const forever: WebSocket[] = []
async function openForever(): Promise<void> {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/events/ws`)
    forever.push(ws)
    ws.addEventListener('close', (e) => console.log(`SOAKPLANTCLOSED code=${e.code} reason=${e.reason}`))
    await within(new Promise<void>((res, rej) => { ws.onmessage = (e) => { const m = JSON.parse(String(e.data)); if (typeof m.seq === 'number') ws.send(JSON.stringify({ ack: m.seq })); res() }; ws.onerror = () => rej(new Error('planted subscriber error')) }), 20000, 'planted subscriber')
}
const proc = () => {
    const status = readFileSync(`/proc/${app.pid}/status`, 'utf8')
    const get = (k: string) => Number(new RegExp(`^${k}:\\s+(\\d+)`, 'm').exec(status)?.[1] ?? NaN)
    const tcp = new Map<string, number>()
    for (const f of ['/proc/net/tcp', '/proc/net/tcp6']) for (const l of readFileSync(f, 'utf8').split('\n').slice(1)) { const c = l.trim().split(/\s+/); if (c.length > 9) tcp.set(c[9]!, parseInt(c[2]!.split(':')[1]!, 16)) }
    const fds = { total: 0, mysql: 0, wa: 0, sock: 0, file: 0, other: 0 }
    const waPort = Number(new URL(server.url).port)
    for (const fd of readdirSync(`/proc/${app.pid}/fd`)) {
        let t = ''
        try { t = readlinkSync(`/proc/${app.pid}/fd/${fd}`) } catch { continue }
        fds.total++
        const m = /^socket:\[(\d+)\]/.exec(t)
        if (m) { const port = tcp.get(m[1]!); if (port === dbcfg.port) fds.mysql++; else if (port === waPort) fds.wa++; else fds.sock++ }
        else if (t.startsWith('/')) fds.file++
        else fds.other++
    }
    const stat = readFileSync(`/proc/${app.pid}/stat`, 'utf8').split(') ')[1]!.split(' ')
    return { rss: get('VmRSS'), anon: get('RssAnon'), threads: get('Threads'), cpuMs: (Number(stat[11]) + Number(stat[12])) * 10, fds }
}
const heapsite = () => Number(readFileSync(`${dumpBase}.${shots}`, 'utf8').split('\n')[0]!.split(' ')[1])
const fnames: { symbols: [number, string][] | null } = { symbols: null }
const fnAt = (off: number) => {
    if (fnames.symbols === null) fnames.symbols = (spawnSync('nm', ['-n', '--defined-only', exe], { maxBuffer: 1 << 28 }).stdout?.toString() ?? '').split('\n').map((l) => l.split(' ')).filter((f) => /^[tTwW]$/.test(f[1]!)).map((f) => [parseInt(f[0]!, 16), f[2]!] as [number, string])
    let lo = 0, hi = fnames.symbols.length - 1
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (fnames.symbols[m]![0] <= off) lo = m; else hi = m - 1 }
    return fnames.symbols[lo]?.[1] ?? '?'
}
let shots = 0
const dumpOf = new Map<number, number>()
let lastCpu = 0
async function quietPoint(c: number | string, living: number): Promise<void> {
    if (TRACE) return   // the child is strace: nothing to sample, and a signal sent to it would orphan the app
    await sleep(QUIET)
    const p = proc()
    let extra = ''
    if (arm === 'N') {
        nodeLine = ''
        app.kill('SIGUSR2')
        await until(() => nodeLine !== '', 10000, 'node sample')
        const g = (k: string) => Number(new RegExp(`${k}=(\\d+)`).exec(nodeLine)?.[1] ?? NaN)
        const res = (/res=(\S*)/.exec(nodeLine)?.[1] ?? '').split(',')
        extra = ` live=${g('heap') + g('ext')} timers=${res.filter((x) => x === 'Timeout').length} resources=${res.length}`
    } else if (arm === 'C') {
        collected = ''; parks = []
        app.kill('SIGURG')
        await until(() => collected !== '', 10000, 'collection')
        await sleep(300)
        const n = shots + 1
        app.kill('SIGUSR2')
        await until(() => existsSync(`${dumpBase}.${n}`), 10000, 'dump')
        await sleep(500)
        shots = n
        if (typeof c === 'number') dumpOf.set(c, n)
        const g = (k: string) => Number(new RegExp(` ${k}=(\\d+)`).exec(collected)?.[1] ?? NaN)
        let parked = 0, sole = 0
        for (const l of parks) {
            const t = /^LABPARK total parked=(\d+) sole=(\d+)/.exec(l)
            if (t) { parked = Number(t[1]); sole = Number(t[2]); continue }
            const f = /^LABPARK fn=(\d+) parked=(\d+) sole=(\d+)/.exec(l)
            if (f && Number(f[3]) > 0) console.log(`SOAKPARK cycle=${c} parked=${f[2]} sole=${f[3]} fn=${fnAt(Number(f[1]))}`)
        }
        extra = ` live=${heapsite()} timers=${g('timers')} parked=${parked} sole=${sole} freed=${g('freed')}`
    }
    const [[conns]] = await admin.query('SELECT COUNT(*) AS n FROM information_schema.processlist WHERE db = ?', [DB])
    const [[trx]] = await admin.query('SELECT COUNT(*) AS n FROM information_schema.innodb_trx')
    const list = await req('GET', '/sessions', undefined, true)
    const sorted = lat.slice().sort((a, b) => a - b)
    const q = (x: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * x))]?.toFixed(1)
    console.log(`SOAK arm=${arm} cycle=${c} rss=${p.rss} anon=${p.anon}${extra} threads=${p.threads} fds=${p.fds.total} fd_mysql=${p.fds.mysql} fd_wa=${p.fds.wa} fd_sock=${p.fds.sock} fd_file=${p.fds.file} fd_other=${p.fds.other} mysql_conns=${conns.n} mysql_trx=${trx.n} cpu_ms=${p.cpuMs - lastCpu} http_p50=${q(0.5)} http_p99=${q(0.99)}`)
    console.log(`SOAKCOUNT arm=${arm} cycle=${c} requests=${requests} in=${inbound} out=${outbound} live=${list.liveCount}`)
    if (list.liveCount !== living + 1) fail(`cycle ${c}: ${list.liveCount} sessions live, expected ${living + 1}`)
    lastCpu = p.cpuMs
    lat = []
}
/* a site GROWS when its blocks or bytes rise in both halves a..m, m..b, the smaller rate at least half the larger, and by 8 blocks or more */
function sites(cycles: number): void {
    const report = (c: number) => {
        const r = spawnSync('python3', [`${process.env.BENCH_DIR}/harness/heapsite.py`, exe, `${dumpBase}.${dumpOf.get(c)}`], { maxBuffer: 1 << 28, env: { ...process.env, HS_FRAMES: '4', HS_FLOOR: '0' } })
        return new Map(r.stdout.toString().split('\n').filter((l) => l.startsWith('ROW|')).map((l) => { const f = l.split('|'); return [`${f[3]}|${f[4]}`, [Number(f[1]), Number(f[2])]] }))
    }
    const a = 10, b = cycles - (cycles % 2), m = a + 2 * Math.round((b - a) / 4)
    const rows = [a, m, b].map(report)
    const keys = new Set(rows.flatMap((r) => [...r.keys()]))
    const grows: any[] = []
    for (const k of keys) {
        const [x, y, z] = rows.map((r) => r.get(k) ?? [0, 0]) as [number[], number[], number[]]
        const both = (i: number) => { const p = (y[i]! - x[i]!) / (m - a), q = (z[i]! - y[i]!) / (b - m); return p > 0 && q > 0 && Math.min(p, q) >= Math.max(p, q) / 2 }
        if ((both(0) || both(1)) && z[1]! - x[1]! >= 8) grows.push([(z[0]! - x[0]!) / (b - a), (z[1]! - x[1]!) / (b - a), x, y, z, k])
    }
    console.log(`SITERULE cycles a=${a} m=${m} b=${b}: ${keys.size} sites, ${grows.length} grow; ${grows.reduce((t, g) => t + g[0], 0).toFixed(0)} B and ${grows.reduce((t, g) => t + g[1], 0).toFixed(1)} blocks per cycle`)
    for (const g of grows.sort((u, v) => v[0] - u[0]).slice(0, 40)) console.log(`SITE|${g[0].toFixed(0)}|${g[1].toFixed(2)}|blocks ${g[2][1]}>${g[3][1]}>${g[4][1]}|${g[5].slice(0, 400)}`)
}

/* CPU of every thread of the app in ms, from the scheduler's nanoseconds */
const cpuNow = () => {
    let ns = 0
    for (const t of readdirSync(`/proc/${app.pid}/task`)) { try { ns += Number(readFileSync(`/proc/${app.pid}/task/${t}/schedstat`, 'utf8').split(' ')[0]) } catch {} }
    return ns / 1e6
}
let connects = 0
diagnostics.subscribe('undici:client:connected', () => { connects++ })
const ROUTES = ['/s/drive/health', '/s/drive/store/threads?limit=1']
const PAUSES = [0, 100, 1000, 5000]
async function probe(): Promise<void> {
    const plan: { route: string; pause: number }[] = []
    for (const route of ROUTES) for (const pause of PAUSES) for (let i = 0; i < PROBE; i++) plan.push({ route, pause })
    let seed = 1
    const rnd = () => (seed = (seed * 48271) % 2147483647)
    for (let i = plan.length - 1; i > 0; i--) { const j = rnd() % (i + 1); [plan[i], plan[j]] = [plan[j]!, plan[i]!] }
    const got = new Map<string, { ms: number[]; cpu: number[]; fresh: number }>()
    for (const p of plan) {
        if (p.pause) await sleep(p.pause)
        const c0 = cpuNow(), n0 = connects, t = performance.now()
        const r = await fetch(`http://127.0.0.1:${PORT}${p.route}`)
        const text = await r.text()
        const ms = performance.now() - t, cpu = cpuNow() - c0
        if (r.status !== 200 || !text.startsWith('{"ok":true')) throw new Error(`probe ${p.route}: status ${r.status} ${text.slice(0, 200)}`)
        const k = `route=${p.route.split('?')[0]} silence=${p.pause}ms`
        let g = got.get(k)
        if (!g) got.set(k, (g = { ms: [], cpu: [], fresh: 0 }))
        g.ms.push(ms); g.cpu.push(cpu); if (connects !== n0) g.fresh++
    }
    const q = (v: number[], x: number) => [...v].sort((a, b) => a - b)[Math.min(v.length - 1, Math.floor(v.length * x))]!.toFixed(2)
    for (const [k, g] of [...got].sort()) console.log(`SOAKPROBE arm=${arm} ${k} n=${g.ms.length} p50=${q(g.ms, 0.5)} p90=${q(g.ms, 0.9)} p99=${q(g.ms, 0.99)} cpu_mean=${(g.cpu.reduce((a, b) => a + b, 0) / g.cpu.length).toFixed(2)} cpu_p50=${q(g.cpu, 0.5)} new_connections=${g.fresh}`)
}
const living: S[][] = []
try {
    await until(() => listening || exited !== null, 120000, 'store ready')
    if (exited !== null) throw new Error(`the app exited ${exited}: ${tail}`)
    if (!TRACE) await quietPoint(0, 0)
    for (let c = 1; c <= CYCLES && exited === null; c++) {
        try {
            const a = await createSession(`a${c}`), b = await createSession(`b${c}`), d = await createSession(`d${c}`)
            for (const s of [a, b, d]) await talk(s)
            await subscriber(a)
            const again = nextLogin(a.phone)
            logins.get(a.phone).config.connection.close(1011, 'drop')
            await within(again, 60000, `${a.id} login after the drop`)
            await until(async () => (await req('GET', `/s/${a.id}/health`, undefined, true)).connection.connected === true, 30000, `${a.id} connected after the drop`)
            await talk(a)
            /* a drop in the middle of traffic: what is in flight is not counted; afterwards no transaction and no connection may be left */
            const pipeline = logins.get(a.phone)
            const burst = await server.createFakePeer({ jid: `55117${String(10000000 + ++peerSerial)}@s.whatsapp.net` }, pipeline)
            await burst.sendConversation('warm')
            for (let i = 0; i < 20; i++) void burst.sendConversation(`burst ${i}`).catch(() => {})
            const again2 = nextLogin(a.phone)
            await sleep(15)
            pipeline.config.connection.close(1011, 'drop')
            await within(again2, 60000, `${a.id} login after the drop in traffic`)
            await until(async () => (await req('GET', `/s/${a.id}/health`, undefined, true)).connection.connected === true, 30000, `${a.id} connected after the second drop`)
            await talk(a)
            if (PLANT === 'fd') await openForever()
            await req('POST', `/s/${b.id}/disconnect`)
            if (PLANT === 'object') planted++; else await req('POST', `/sessions/remove?id=${d.id}&purge=1`)
            living.push([a, b])
            while (living.length > KEEP) for (const s of living.shift()!) await req('POST', `/sessions/remove?id=${s.id}&purge=1`)
        } catch (err) {
            fail(`cycle ${c}: ${err instanceof Error ? err.message : String(err)}`)
            console.log(`SOAKTAIL arm=${arm}\n${tail.slice(-3000)}`)
            break
        }
        await quietPoint(c, living.flat().length + planted)
    }
    if (exited === null && errors.length === 0) {
        if (arm === 'C' && CYCLES >= 20) sites(CYCLES)
        if (TRACE) for (let i = 0; i < 3; i++) for (const route of ROUTES) { await sleep(i === 0 ? 6000 : 1); await req('GET', route) }
        if (PROBE && !TRACE) await probe()
        const all = living.flat()
        for (const s of all.filter((x) => x.id.startsWith('b'))) await req('POST', `/sessions/remove?id=${s.id}&purge=1`)
        console.log(`SOAKDRAIN arm=${arm} removed_disconnected=${all.length / 2}`)
        await quietPoint('drain-disconnected', all.length / 2 + planted)
        for (const s of all.filter((x) => x.id.startsWith('a'))) await req('POST', `/sessions/remove?id=${s.id}&purge=1`)
        console.log(`SOAKDRAIN arm=${arm} removed_connected=${all.length / 2}`)
        await quietPoint('drain-connected', planted)
    }
    for (const w of forever) w.close()
    if (exited === null) await req('POST', '/s/drive/shutdown').catch((e) => fail(`shutdown: ${e}`))
} catch (err) { fail(err instanceof Error ? err.message : String(err)) }
for (let i = 0; i < 240 && exited === null; i++) await sleep(250)
if (exited === null) { fail('the app did not exit after shutdown'); app.kill('SIGTERM') }
latencies()
console.log(`SOAKEND arm=${arm} exit=${exited} errors=${errors.length} requests=${requests} in=${inbound} out=${outbound}`)
await server.stop(); await admin.end(); appLog.end()
process.exit(errors.length === 0 && exited === 0 ? 0 : 1)
