/* LAB (agentreq): multi-rest.mts <exe> : the REST app (never edited) with LAB_N sessions in one process and one message a second in total, round robin
 * over the sessions and over 5 established contacts of each. Arms: shipped, shipped2 (A/A), drop0 (SCR_TEXT_DROP=0), node; order rotated by REP.
 * Env: ZAPO_FAKE_SERVER, REST_APPDIR, LAB_N, LAB_DIR (send|recv), REP, LAB_WIN_S, LAB_ARMS. */
import { spawn } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const exe = process.argv[2]!
const FS = resolve(process.env.ZAPO_FAKE_SERVER!)
const imp = (rel: string) => import(pathToFileURL(join(FS, 'src', rel)).href)
const { FakeWaServer } = await imp('api/FakeWaServer')
const { parsePairingQrString } = await imp('protocol/auth/pair-device')
const { bytesToHex } = await imp('transport/util')
const APPDIR = process.env.REST_APPDIR!
const PORT = 18800
const N = Number(process.env.LAB_N ?? 1)
const DIR = process.env.LAB_DIR ?? 'send'
const REP = Number(process.env.REP ?? 1)
const WIN = Number(process.env.LAB_WIN_S ?? 240)
const PEERS = Number(process.env.LAB_PEERS ?? 5)
const MODE = process.env.LAB_MODE ?? 'time'
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const within = <T,>(p: Promise<T>, ms: number, what: string): Promise<T> => Promise.race([p, sleep(ms).then(() => { throw new Error(`${what}: not within ${ms} ms`) })]) as Promise<T>

const mysql = createRequire(APPDIR + '/package.json')('mysql2/promise')
const dbcfg = { host: '127.0.0.1', port: 3306, user: 'root', password: '' }
const STAT = MODE === 'count' ? { SCR_TEXT_DROP_STAT: '1', SCR_HEAP_TRIM_STAT: '1', SCR_IDLE_COLLECT_STAT: '1' } : {}
const OFF = { ZAPO_MYSQL_CLEANUP: '0' } // an instrument of this rig: the app's own switch, not a proposal
const ENVS: Record<string, Record<string, string>> = { shipped: STAT, off: { ...STAT, ...OFF }, node: {}, nodeoff: OFF }
/* one statement's kind: its text with every value cut off */
const kindOf = (t: string) => t.replace(/\s+/g, ' ').replace(/x?'(?:[^'\\]|\\.|'')*'/gi, '?').replace(/\b\d+(\.\d+)?\b/g, '?').replace(/\?( ?, ?\?)+/g, '?+').replace(/(\([^()]*\))( ?, ?\1)+/g, '$1+').slice(0, 220)

async function run(arm: string) {
    const db = `zapo_mr_${arm}`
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
    const env: NodeJS.ProcessEnv = { ...process.env, ...ENVS[arm], ZAPO_REST_HOST: '127.0.0.1', ZAPO_REST_PORT: String(PORT), ZAPO_SESSION: 'drive', ZAPO_AUTOCONNECT: '0',
        ZAPO_REST_ALLOW_SHUTDOWN: '1', ZAPO_MYSQL_PORT: '3306', ZAPO_MYSQL_DATABASE: db,
        ZAPO_WS_URL: server.url, ZAPO_WS_CA_PUB: bytesToHex(server.noiseRootCa.publicKey), ZAPO_WS_CA_SERIAL: String(server.noiseRootCa.serial) }
    const app = arm.startsWith('node') ? spawn(process.execPath, [join(APPDIR, 'zapo-rest-mysql.ts')], { cwd: APPDIR, env, stdio: ['ignore', 'pipe', 'pipe'] }) : spawn(exe, [], { cwd: APPDIR, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let listening = false, tail = ''
    const lines: Record<string, number> = {}
    for (const s of [app.stdout, app.stderr]) s!.on('data', (d: Buffer) => {
        const t = d.toString()
        for (const m of t.matchAll(/^\[(textdrop|romdrop|heaptrim\] window|idlecollect)/gm)) { const k = m[1]!.replace('] window', ''); lines[k] = (lines[k] ?? 0) + 1 }
        tail = (tail + t).slice(-4000); if (tail.includes('store    : ready')) listening = true
    })
    let exited: number | string | null = null
    app.on('exit', (c, s) => { exited = c ?? s })
    const req = async (method: string, path: string, body?: unknown): Promise<any> => {
        const r = await fetch(`http://127.0.0.1:${PORT}${path}`, body === undefined ? { method } : { method, body: JSON.stringify(body), headers: { 'content-type': 'application/json' } })
        const j = JSON.parse(await r.text())
        if (r.status !== 200 || j?.ok !== true) throw new Error(`${method} ${path}: ${r.status} ${JSON.stringify(j).slice(0, 300)}`)
        return j.result
    }
    const until = async (f: () => Promise<boolean> | boolean, ms: number, what: string) => { const t = Date.now(); while (!(await f())) { if (exited !== null || Date.now() - t > ms) throw new Error(`${what}: not within ${ms} ms (exit ${exited}): ${tail.slice(-1500)}`); await sleep(100) } }
    const sample = () => {
        let ns = 0
        for (const t of readdirSync(`/proc/${app.pid}/task`)) { try { ns += Number(readFileSync(`/proc/${app.pid}/task/${t}/schedstat`, 'utf8').split(' ')[0]) } catch {} }
        const status = readFileSync(`/proc/${app.pid}/status`, 'utf8')
        const get = (k: string) => Number(new RegExp(`^${k}:\\s+(\\d+)`, 'm').exec(status)?.[1] ?? NaN)
        const stat = readFileSync(`/proc/${app.pid}/stat`, 'utf8')
        return { sched: ns / 1e6, rss: get('VmRSS'), hwm: get('VmHWM'), minflt: Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[7]) }
    }
    const spy = MODE === 'count' ? await mysql.createConnection(dbcfg) : null
    if (spy) await spy.query("UPDATE performance_schema.setup_consumers SET ENABLED='YES' WHERE NAME='events_statements_history_long'")
    /* the app's statements since the last call: kind -> [executions, rows returned] */
    const statements = async () => {
        const out: Record<string, [number, number]> = {}
        if (!spy) return out
        const [rows] = await spy.query('SELECT EVENT_NAME AS e, SQL_TEXT AS t, ROWS_SENT AS r FROM performance_schema.events_statements_history_long WHERE CURRENT_SCHEMA = ?', [db])
        await spy.query('TRUNCATE performance_schema.events_statements_history_long')
        for (const row of rows as any[]) {
            const k = `${String(row.e).replace('statement/', '')} ${row.t === null ? '' : kindOf(String(row.t))}`
            const c = (out[k] ??= [0, 0]); c[0]++; c[1] += Number(row.r)
        }
        return out
    }
    /* every prepared statement the server holds for the app: text -> [executions, rows returned], cumulative */
    const prepared = async () => {
        const out: Record<string, [number, number]> = {}
        if (!spy) return out
        const [rows] = await spy.query('SELECT p.SQL_TEXT AS t, p.COUNT_EXECUTE AS n, p.SUM_ROWS_SENT AS r FROM performance_schema.prepared_statements_instances p JOIN performance_schema.threads h ON h.THREAD_ID = p.OWNER_THREAD_ID WHERE h.PROCESSLIST_DB = ?', [db])
        for (const row of rows as any[]) { const c = (out[kindOf(String(row.t))] ??= [0, 0]); c[0] += Number(row.n); c[1] += Number(row.r) }
        return out
    }
    const add = (to: Record<string, [number, number]>, from: Record<string, [number, number]>) => { for (const k in from) { const c = (to[k] ??= [0, 0]); c[0] += from[k]![0]; c[1] += from[k]![1] } }
    const wire = async () => {
        if (!spy) return { sent: 0, received: 0 }
        const [rows] = await spy.query("SELECT s.VARIABLE_NAME AS n, SUM(s.VARIABLE_VALUE) AS v FROM performance_schema.status_by_thread s JOIN performance_schema.threads t USING (THREAD_ID) WHERE t.PROCESSLIST_DB = ? AND s.VARIABLE_NAME IN ('Bytes_sent','Bytes_received') GROUP BY s.VARIABLE_NAME", [db])
        const get = (n: string) => Number((rows as any[]).find((r) => r.n === n)?.v ?? 0)
        return { sent: get('Bytes_received'), received: get('Bytes_sent') } // as the app sees them
    }
    try {
        await until(() => listening, 120000, 'store ready')
        const sessions: { id: string; peers: any[]; sent: number; recv: number }[] = []
        const inbound = async (s: { id: string }) => (await req('GET', `/s/${s.id}/health`)).counts.received as number
        let firstMade = 0, lastMade = 0
        for (let k = 0; k < N; k++) {
            const id = `s${k + 1}`, phone = `55119${String(k + 1).padStart(8, '0')}`
            const reg = new Promise<any>((r) => { pairing = r })
            await req('POST', `/sessions/create?id=${id}`)
            const registration = await within(reg, 60000, `registration ${id}`)
            const login = new Promise<any>((r) => { loggedIn = r })
            await server.runPairing(registration, { deviceJid: `${phone}:7@s.whatsapp.net` }, async () => {
                let qr: string | null = null
                await until(async () => (qr = (await req('GET', `/s/${id}/qr`)).qr) != null, 60000, `qr ${id}`)
                const p = parsePairingQrString(String(qr).trim())
                return { advSecretKey: p.advSecretKey, identityPublicKey: p.identityPublicKey }
            })
            const pipeline = await within(login, 60000, `login ${id}`)
            await until(async () => (await req('GET', `/s/${id}/health`)).connection.connected === true, 60000, `connected ${id}`)
            const peers: any[] = []
            for (let i = 0; i < PEERS; i++) peers.push(await server.createFakePeer({ jid: `55118${String(10000000 + k * 100 + i)}@s.whatsapp.net` }, pipeline))
            sessions.push({ id, peers, sent: 0, recv: await inbound({ id }) })
            lastMade = performance.now()
            firstMade ||= lastMade
        }
        let firstContact = 0
        const send = async (k: number, p: number, i: number) => {
            const s = sessions[k]!, peer = s.peers[p]
            const got = peer.expectMessage({ timeoutMs: 60000 })
            await req('POST', `/s/${s.id}/message/sendText`, { to: peer.jid, text: `pace ${i}` })
            const r: any = await got
            if (r.encType === 'pkmsg') firstContact++
            s.sent++
        }
        const recv = async (k: number, p: number, i: number) => { const s = sessions[k]!; await s.peers[p].sendConversation(`pace ${i}`); s.recv++ }
        const allIn = async () => { for (const s of sessions) await until(async () => (await inbound(s)) >= s.recv, 60000, `received ${s.id}`) }
        for (let k = 0; k < N; k++) for (let p = 0; p < PEERS; p++) { await send(k, p, p); await recv(k, p, p) }
        await allIn()
        for (const s of sessions) if ((await req('GET', `/s/${s.id}/health`)).connection.connected !== true) throw new Error(`${s.id} not connected`)
        console.log(`PREFLIGHT ${arm} n=${N}: ${sessions.length} sessions paired, each sent ${sessions.map((s) => s.sent).join(',')} and received ${sessions.map((s) => s.recv).join(',')}`)
        const warm = await statements()
        if (spy && Object.keys(warm).length === 0) throw new Error('statement capture is empty after the warm-up')
        // the first cleanup pass (60 s after each session) has its own interval, the same in every arm
        const warmLate = performance.now() > firstMade + 52000
        await sleep(Math.max(0, firstMade + 55000 - performance.now()))
        const f0 = sample(), ft0 = performance.now()
        await sleep(Math.max(0, lastMade + 75000 - performance.now()))
        const f1 = sample(), ft1 = performance.now()
        const firstKinds = await statements()
        // silence over two whole periods
        const linesIdle0 = { ...lines }
        const idle0 = sample(), it0 = performance.now()
        await sleep(120000)
        const idle1 = sample(), idleS = (performance.now() - it0) / 1000
        const idleKinds = await statements()
        const linesAt = { ...lines }, wire0 = await wire(), prep0 = await prepared()
        const kinds: Record<string, [number, number]> = {}
        firstContact = 0
        const before = sessions.map((s) => (DIR === 'send' ? s.sent : s.recv))
        const a = sample()
        const rss: number[] = []
        const timer = setInterval(() => { try { rss.push(sample().rss) } catch {} }, 5000)
        const t0 = performance.now()
        let n = 0
        for (; n < WIN; n++) {
            const wait = t0 + n * 1000 - performance.now()
            if (wait > 0) await sleep(wait)
            const k = n % N, p = Math.floor(n / N) % PEERS
            if (spy && n > 0) add(kinds, await statements())
            await (DIR === 'send' ? send(k, p, 100 + n) : recv(k, p, 100 + n))
        }
        const rest = t0 + WIN * 1000 - performance.now()
        if (rest > 0) await sleep(rest)
        const b = sample()
        const wall = (performance.now() - t0) / 1000
        clearInterval(timer)
        await allIn()
        add(kinds, await statements())
        const wire1 = await wire()
        const prep1 = await prepared()
        if (spy) for (const k in prep1) { const n = prep1[k]![0] - (prep0[k]?.[0] ?? 0), r = prep1[k]![1] - (prep0[k]?.[1] ?? 0); if (n !== 0) console.log(`P ${N}x${PEERS} ${DIR} ${arm} msgs=${WIN} n=${n} rows=${r} :: ${k}`) }
        const linesEnd = { ...lines }
        await sleep(3000)
        if (spy) {
            const per = (o: Record<string, number>, p: Record<string, number>) => Object.fromEntries(['textdrop', 'romdrop', 'heaptrim', 'idlecollect'].map((k) => [k, (o[k] ?? 0) - (p[k] ?? 0)]))
            console.log('C ' + JSON.stringify({ n: N, peers: PEERS, dir: DIR, arm, msgs: n, kinds, idleKinds, firstKinds, minflt: b.minflt - a.minflt, idleMinflt: idle1.minflt - idle0.minflt, idleS, idleLines: per(linesAt, linesIdle0), winLines: per(linesEnd, linesAt) }))
            await spy.end()
        }
        const spread = sessions.map((s, k) => (DIR === 'send' ? s.sent : s.recv) - before[k]!)
        await req('POST', '/s/s1/shutdown').catch(() => {})
        for (let i = 0; i < 240 && exited === null; i++) await sleep(250)
        const valid = !warmLate && exited === 0 && firstContact === 0 && Math.max(...spread) - Math.min(...spread) <= 1 && spread.reduce((x, y) => x + y, 0) === n && wall < WIN * 1.02
        console.log(`SPREAD ${arm} n=${N}: ${spread.join(',')}`)
        console.log(`R n=${N} peers=${PEERS} dir=${DIR} rep=${REP} arm=${arm} cpuMsg=${((b.sched - a.sched) / n).toFixed(3)} winS=${wall.toFixed(1)} idleMs=${(idle1.sched - idle0.sched).toFixed(0)} idleS=${idleS.toFixed(1)} idleMinflt=${idle1.minflt - idle0.minflt} firstMs=${(f1.sched - f0.sched).toFixed(0)} firstS=${((ft1 - ft0) / 1000).toFixed(1)} minfltMsg=${((b.minflt - a.minflt) / n).toFixed(1)} rssTraffic=${Math.round(rss.reduce((x, y) => x + y, 0) / rss.length)} peak=${b.hwm} msgs=${n} warmLate=${warmLate ? 1 : 0} valid=${valid ? 1 : 0}`)
        if (!valid) { console.log(`INVALID exit=${exited} firstContact=${firstContact}`); process.exitCode = 1 }
    } finally {
        if (exited === null) app.kill('SIGTERM') // our own child
        await server.stop()
    }
}
const all = (process.env.LAB_ARMS ?? 'shipped,off,node,nodeoff').split(',')
for (let i = 0; i < all.length; i++) await run(all[(i + REP - 1) % all.length]!)
process.exit(process.exitCode ?? 0)
