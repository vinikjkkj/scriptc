/* lab/cpucore: rest-pace.mts <exe> <out-dir> : CPU and memory of one paced message through the REST app (never edited), against the zapo fake server (Node).
 * One arm = one app process: pair a session, open established chats with 5 contacts (both sides past the pre-key stage), warm, then
 *   idle window (only the client's own keepalives), paced window (send = POST sendText and the contact decrypts it; recv = the contact sends),
 *   silent window. Arms are env switches of the same binary, plus Node. Env: ZAPO_FAKE_SERVER, REST_APPDIR, LAB_GAP, LAB_DIR, LAB_KIND (meas | ctl), REP. */
import { spawn, spawnSync } from 'node:child_process'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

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
const ENVS: Record<string, Record<string, string>> = { all: {}, gap: { SCR_LAB_QUIET_DROP: '1' }, gap2: { SCR_LAB_QUIET_DROP: '1', SCR_LAB_KEEP_MS: '2000' }, none: OFF, node: {}, gapnc: { SCR_LAB_QUIET_DROP: '1', ZAPO_MYSQL_CLEANUP: '0' }, base: {}, base2: {}, cand: {}, f1024: { SCR_LAB_FLOOR: '1024' }, f256: { SCR_LAB_FLOOR: '256' } }

async function run(arm: string) {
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
    const env: NodeJS.ProcessEnv = { ...process.env, ...ENVS[arm], ...(KIND === 'ctl' ? { SCR_LAB_QD_TRACE: '1' } : {}), ...(KIND === 'floorc' || KIND === 'floord' ? { SCR_LAB_PASS: '1' } : {}),
        ZAPO_REST_HOST: '127.0.0.1', ZAPO_REST_PORT: String(PORT), ZAPO_SESSION: 'drive', ZAPO_AUTOCONNECT: '0', ZAPO_REST_ALLOW_SHUTDOWN: '1',
        ZAPO_MYSQL_PORT: String(dbcfg.port), ZAPO_MYSQL_DATABASE: db,
        ZAPO_WS_URL: server.url, ZAPO_WS_CA_PUB: bytesToHex(server.noiseRootCa.publicKey), ZAPO_WS_CA_SERIAL: String(server.noiseRootCa.serial) }
    const cmd = arm === 'node' ? [process.execPath, ...(KIND === 'perf' ? ['--perf-basic-prof', '--interpreted-frames-native-stack'] : []), join(APPDIR, 'zapo-rest-mysql.ts')] : [KIND === 'pair' ? process.env[arm === 'cand' ? 'LAB_BIN_CAND' : 'LAB_BIN_BASE']! : exe]
    if (KIND === 'vg' && arm !== 'node') cmd.unshift('valgrind', '--tool=callgrind', '--instr-atstart=no', `--callgrind-out-file=${OUT}/cg.${arm}`)
    const app = spawn(cmd[0]!, cmd.slice(1), { cwd: APPDIR, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let listening = false, tail = '', window = ''
    const passes: string[] = []
    const every: [string, string][] = []
    const qd: Record<string, { event: number[]; cluster: number[]; at: string[] }> = {}
    const begun = performance.now()
    for (const s of [app.stdout, app.stderr]) {
        let part = ''
        s!.on('data', (d: Buffer) => {
            const lines = (part + d.toString()).split('\n'); part = lines.pop()!
            for (const l of lines) {
                if (l.startsWith('[pass ')) { if (window === 'pace') passes.push(l); every.push([window || 'outside', l]); continue }
                if (l.startsWith('[qd]')) {
                    const q = /^\[qd\] (event|cluster).* net=(\d+)/.exec(l)
                    if (q && window) {
                        const w = (qd[window] ??= { event: [], cluster: [], at: [] })
                        w[q[1] as 'event' | 'cluster'].push(Number(q[2]))
                        if (q[1] === 'event' && window !== 'pace') w.at.push(`${((performance.now() - begun) / 1000).toFixed(1)}s:${q[2]}`)
                    }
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
    let firstContact = 0, sent = 0
    const lat: number[] = []
    const send = async (i: number, timed: boolean) => {
        const peer = peers[i % 5]
        const got = peer.expectMessage({ timeoutMs: 30000 })
        const t = performance.now()
        await req('POST', '/s/s1/message/sendText', { to: peer.jid, text: `pace ${i}` })
        if (timed) lat.push(performance.now() - t)
        const r: any = await got
        if (r.encType === 'pkmsg') firstContact++
        sent++
    }
    const recv = async (i: number) => { await peers[i % 5].sendConversation(`pace ${i}`); inbound++ }
    for (let i = 0; i < 5; i++) { await send(i, false); await recv(i) }
    await until(async () => (await received()) >= inbound, 30000, 'replies received')
    for (let i = 0; i < 20; i++) await (DIR === 'send' ? send(i, false) : recv(i))
    await until(async () => (await received()) >= inbound, 30000, 'warm received')
    await sleep(15000)

    const idleS = KIND === 'ctl' ? 180 : 30
    window = 'idle'
    const idle0 = sample()
    await sleep(idleS * 1000)
    const idle1 = sample()

    const winS = KIND === 'ctl' ? 40 : GAP >= 5000 ? 150 : 120
    firstContact = 0
    const before = inbound
    window = 'pace'
    const a = sample()
    const rss: number[] = [a.rss]
    const timer = setInterval(() => { try { rss.push(sample().rss) } catch {} }, 5000)
    let tool: any = null
    if (KIND === 'vg' && arm !== 'node') console.log('vg on', spawnSync('callgrind_control', ['-i', 'on', String(app.pid)], { stdio: 'inherit' }).status)
    if (KIND === 'strace') tool = spawn('strace', ['-f', '-c', '-S', 'calls', '-o', `${OUT}/strace-${arm}.txt`, '-p', String(app.pid)], { stdio: 'inherit' })
    if (KIND === 'perf') tool = spawn('perf', ['record', '-e', 'task-clock', '-c', '100000', '--call-graph', arm === 'node' ? 'fp' : 'dwarf', '-o', `${OUT}/perf-${arm}.data`, '-p', String(app.pid)], { stdio: 'inherit' })
    const end = performance.now() + winS * 1000
    let n = 0
    while (performance.now() < end) {
        await (DIR === 'send' ? send(100 + n, true) : recv(100 + n))
        n++
        await sleep(GAP)
    }
    clearInterval(timer)
    const b = sample()
    if (KIND === 'vg' && arm !== 'node') console.log('vg off', spawnSync('callgrind_control', ['-i', 'off', String(app.pid)], { stdio: 'inherit' }).status)
    if (tool) { tool.kill('SIGINT'); if (tool.exitCode === null && tool.signalCode === null) await new Promise((r) => tool.on('exit', r)) }
    if (KIND === 'strace') console.log(`STRACE ${arm} msgs=${n}\n` + readFileSync(`${OUT}/strace-${arm}.txt`, 'utf8'))
    if (KIND === 'perf') spawnSync('bash', ['-c', `perf script -i ${OUT}/perf-${arm}.data 2>/dev/null | gzip > ${OUT}/perf-${arm}.script.gz; rm ${OUT}/perf-${arm}.data`], { stdio: 'inherit' })
    window = 'after'
    await sleep(2500)
    const quiet = sample().rss
    await sleep(57500)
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
    if (KIND === 'floord') {
        let count = 0, differ = 0, u4 = 0, u1 = 0
        const why: Record<string, number> = {}, phase: Record<string, number> = {}, shown: string[] = []
        for (const [w, l] of every) {
            const f = l.slice(6, -1).split(' '), visits = Number(f[2]), freed = Number(f[3])
            const p4 = visits < 4096 + freed * 64, p1 = visits < 1024 + freed * 64
            count++; why[f[0]!] = (why[f[0]!] ?? 0) + 1
            if (!p4) u4++
            if (!p1) u1++
            if (p4 !== p1) { differ++; phase[w] = (phase[w] ?? 0) + 1; if (shown.length < 12) shown.push(`${w}:${f[0]} visits=${visits} freed=${freed} live=${f[4]}`) }
        }
        console.log(`DECIDE ${arm}: passes=${count} triggers=${JSON.stringify(why)} unpaid4096=${u4} unpaid1024=${u1} differ=${differ} by-window=${JSON.stringify(phase)}`)
        for (const s of shown) console.log(`DIFF ${arm}: ${s}`)
    }
    if (KIND === 'floorc') {
        const by: Record<string, number[]> = {}
        for (const l of passes) { const f = l.slice(6, -1).split(' '); const x = (by[f[0]!] ??= [0, 0, 0, 0]); x[0]!++; x[1]! += Number(f[2]); x[2]! += Number(f[3]); x[3]! += Number(f[5]) }
        console.log(`PASSES ${arm}: msgs=${n} ` + (Object.entries(by).map(([k, x]) => `${k}: passes/msg=${(x[0]! / n).toFixed(3)} visits/msg=${(x[1]! / n).toFixed(0)} freed/msg=${(x[2]! / n).toFixed(1)} visits/pass=${(x[1]! / x[0]!).toFixed(0)} us/msg=${(x[3]! / n / 1000).toFixed(0)}`).join(' | ') || 'none'))
    }
    console.log(`IDLE ${arm}: ${((idle1.sched - idle0.sched) / (idleS / 60)).toFixed(0)} ms/min over ${idleS} s, rss=${idle1.rss}kB`)
    for (const [w, v] of Object.entries(qd)) {
        const big = v.cluster.filter((x) => x >= 128), small = v.cluster.filter((x) => x < 128)
        console.log(`EVENT ${arm} ${w}: msgs=${w === 'pace' ? n : 0} events=${v.event.length} clusters=${v.cluster.length} over128=${big.length} min-over=${big.length ? Math.min(...big) : '-'} max-under=${small.length ? Math.max(...small) : '-'} event-nets=${w === 'pace' ? '-' : v.at.join(',') || '-'}`)
    }
    return { arm, valid, n }
}

/* ctl: the three minutes of keepalives alone and the event counts, in the two keeping arms; meas: every arm, order turned on even reps */
const arms = KIND === 'floord' ? ['base', 'f1024'] : KIND === 'floorc' ? ['base', 'f1024', 'f256'] : KIND === 'ctl' ? ['gap', 'gapnc'] : KIND === 'vg' ? ['none'] : KIND === 'perf' ? ['all', 'node'] : KIND === 'strace' ? ['none', 'all', 'node'] : ['all', 'gap', 'gap2', 'none', 'node']
const runs = []
const trio = ['base', 'f1024', 'base2']
const three = KIND === 'pair' ? ['base', 'cand', 'base2'] : trio
const turned = three.map((_, i) => three[(i + REP - 1) % 3]!)
for (const a of KIND === 'floor2' || KIND === 'pair' ? (Math.floor((REP - 1) / 3) % 2 ? turned.reverse() : turned) : REP % 2 ? arms : [...arms].reverse()) runs.push(await run(a))
writeFileSync(`${OUT}/runs.json`, JSON.stringify({ gap: GAP, dir: DIR, kind: KIND, rep: REP, runs }, null, 1))
process.exit(runs.every((r) => r.valid) ? 0 : 1)
