/* lab/cpucore: rest-pace.mts <exe> <out-dir> : CPU and memory of one paced message through the REST app (never edited), against the zapo fake server (Node).
 * One arm = one app process: pair a session, open established chats with 5 contacts (both sides past the pre-key stage), warm, then
 *   idle window (only the client's own keepalives), paced window (send = POST sendText and the contact decrypts it; recv = the contact sends),
 *   silent window. Arms are env switches of the same binary, plus Node. Env: ZAPO_FAKE_SERVER, REST_APPDIR, LAB_GAP, LAB_DIR, LAB_KIND (meas | ctl), REP. */
import { spawn } from 'node:child_process'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { smapsAt } from './smapsat.mjs'
import { textTiers, tierRow } from './holdmeas.mjs'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { rotated, sample as meas, map as emap, faults, drop, report } from './ordermeas.mjs'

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
const ENVS: Record<string, Record<string, string>> = { all: {}, gap: { SCR_LAB_QUIET_DROP: '1' }, gap2: { SCR_LAB_QUIET_DROP: '1', SCR_LAB_KEEP_MS: '2000' }, none: OFF, node: {}, gapnc: { SCR_LAB_QUIET_DROP: '1', ZAPO_MYSQL_CLEANUP: '0' }, base: {}, base2: {}, lab: {} }

async function run(arm: string) {
    const control = KIND === 'order' && arm.endsWith('!')
    if (control) arm = arm.slice(0, -1)
    const db = `zapo_rp_${arm}`
    const HOLD = KIND === 'hold', SIL = process.env.LAB_MODE === 'silence', tiered = HOLD && (arm === 'shipped' || arm === 'hold' || arm === 'shipped2')
    const admin = await mysql.createConnection(dbcfg)
    await admin.query(`DROP DATABASE IF EXISTS ${db}`); await admin.query(`CREATE DATABASE ${db}`); await admin.end()
    const server = await FakeWaServer.start({ host: '127.0.0.1', port: 0, path: '/ws/chat',
        sessionKey: ({ clientPayload }: any) => (clientPayload.kind === 'login' ? String(clientPayload.username) : 'pending') })
    server.setAbProps({ hash: '186', refreshSeconds: 92216, refreshId: 186, props: Array.from({ length: 40 }, (_, i) => ({ configCode: 1000 + i, configValue: i % 3 === 0 ? 'on' : 'off' })) })
    let pairing: ((pipeline: any) => void) | null = null
    let loggedIn: ((pipeline: any) => void) | null = null
    const seen: string[] = []
    for (const name of ['onConnection', 'onPipeline', 'onCapturedStanza', 'onStanza']) {
        try { (server as any)[name]?.((x: any) => { seen.push(`${new Date().toISOString()} ${name} ${x?.tag ?? x?.clientPayload?.kind ?? ''}`) }) } catch {}
    }
    server.onAuthenticatedPipeline((pipeline: any) => {
        const p = pipeline.clientPayload
        seen.push(`${new Date().toISOString()} authenticated ${p?.kind}`)
        if (p?.kind === 'registration') { pairing?.(pipeline); pairing = null } else if (p?.kind === 'login') { loggedIn?.(pipeline); loggedIn = null }
    })
    const env: NodeJS.ProcessEnv = { ...process.env, ...ENVS[arm], ...(control ? { SCR_TEXT_DROP_STAT: '1' } : {}), ...(KIND === 'ctl' ? { SCR_LAB_QD_TRACE: '1' } : {}),
        ZAPO_REST_HOST: '127.0.0.1', ZAPO_REST_PORT: String(PORT), ZAPO_SESSION: 'drive', ZAPO_AUTOCONNECT: '0', ZAPO_REST_ALLOW_SHUTDOWN: '1',
        ZAPO_MYSQL_PORT: String(dbcfg.port), ZAPO_MYSQL_DATABASE: db,
        ZAPO_WS_URL: server.url, ZAPO_WS_CA_PUB: bytesToHex(server.noiseRootCa.publicKey), ZAPO_WS_CA_SERIAL: String(server.noiseRootCa.serial) }
    const cmd = arm === 'node' ? [process.execPath, join(APPDIR, 'zapo-rest-mysql.ts')] : KIND === 'train' ? [process.env.SCR_PGO_BIN!] : arm === 'ordered' || tiered ? [HOLD && arm === 'hold' ? process.env.ORD_BIN_S! : process.env.ORD_BIN!] : arm.startsWith('plain') ? [exe] : [arm.startsWith('base') ? process.env.BASE_BIN! : arm === 'lab' ? process.env.LAB_BIN! : exe]
    console.log(`START rest ${DIR} ${GAP} rep=${REP} ${arm} sha=${createHash('sha256').update(readFileSync(arm === 'node' ? cmd[1]! : cmd[0]!)).digest('hex').slice(0, 12)} at=${new Date().toISOString()} ${cmd[0]}`)
    const app = spawn(cmd[0]!, cmd.slice(1), { cwd: APPDIR, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let listening = false, tail = '', window = ''
    let counting = false
    const drops: number[] = []
    const qd: Record<string, { event: number[]; cluster: number[]; at: string[] }> = {}
    const begun = performance.now()
    for (const s of [app.stdout, app.stderr]) {
        let part = ''
        s!.on('data', (d: Buffer) => {
            const lines = (part + d.toString()).split('\n'); part = lines.pop()!
            for (const l of lines) {
                if (l.startsWith('[textdrop]')) { const k = drop(l); if (k !== null && counting) drops.push(k); continue }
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

    const map = (phase: string) => { if (KIND === 'mem') { try { console.log(`MAP ${DIR} ${GAP} ${phase} ${smapsAt(app.pid, exe)}`) } catch (e) { console.log(`MAP ${DIR} ${GAP} ${phase} failed ${e}`) } } }
    await until(() => listening || exited !== null, 120000, 'store ready')
    const phone = '5511900000001'
    const reg = new Promise<any>((r) => { pairing = r })
    await req('POST', '/sessions/create?id=s1')
    const asked = Date.now()
    const registration = await within(reg, 30000, 'registration pipeline').catch(async (e: unknown) => {
        console.log(`REGFAIL ${arm} rep=${REP} exited=${exited} after=${Date.now() - asked}ms\nREGFAIL-OUTPUT ${tail}`)
        console.log(`REGFAIL-SERVER ${arm} events=${seen.length} ${seen.slice(-8).join(' | ')}`)
        try {
            for (const t of readdirSync(`/proc/${app.pid}/task`)) {
                const read = (f: string) => { try { return readFileSync(`/proc/${app.pid}/task/${t}/${f}`, 'utf8').trim() } catch (x) { return `unreadable` } }
                console.log(`REGFAIL-TASK ${arm} tid=${t} comm=${read('comm')} ${/^State:.*/m.exec(read('status'))?.[0]} wchan=${read('wchan')} syscall=${read('syscall').split(' ').slice(0, 4).join(' ')} schedstat=${read('schedstat')}`)
            }
            console.log(`REGFAIL-SOCKETS ${arm}\n${execFileSync('ss', ['-tanpi'], { encoding: 'utf8' }).split('\n').filter((l, i, all) => l.includes(`pid=${app.pid},`) || (all[i - 1] ?? '').includes(`pid=${app.pid},`)).join('\n')}`)
            const admin2 = await mysql.createConnection(dbcfg)
            const [procs] = await admin2.query('SHOW FULL PROCESSLIST'); await admin2.end()
            console.log(`REGFAIL-MYSQL ${arm} ${JSON.stringify(procs)}`)
        } catch (x) { console.log(`REGFAIL-DUMP-ERROR ${arm} ${x}`) }
        if (!process.env.LAB_REG) throw e
        return null
    })
    if (process.env.LAB_REG) {
        console.log(`REG ${arm} ok=${registration !== null} ms=${Date.now() - asked} exited=${exited}`)
        app.kill('SIGKILL'); await server.stop().catch(() => {})
        return { arm, valid: registration !== null, n: 0 }
    }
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
    for (let i = 0; i < 5; i++) peers.push(await server.createFakePeer({ jid: `${KIND === 'train' ? '55119' : '55118'}${String((KIND === 'train' ? 20000000 : 10000000) + i)}@s.whatsapp.net` }, pipeline))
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
    if (KIND === 'train') {
        console.log('TRAIN-WARM')
        for (let i = 0; i < 60; i++) { if (i % 2) await recv(i); else await send(i, false); await sleep(i % 10 === 9 ? 2500 : 200) }
        await until(async () => (await received()) >= inbound, 30000, 'train received')
        await sleep(3000)
        await req('POST', '/s/s1/shutdown').catch(() => {})
        for (let i = 0; i < 240 && exited === null; i++) await sleep(250)
        if (exited === null) app.kill('SIGTERM') // our own child
        await server.stop()
        console.log(`TRAIN done: exit=${exited} sent=${sent} received=${inbound}`)
        return { arm, valid: exited === 0, n: sent }
    }
    for (let i = 0; i < 20; i++) await (DIR === 'send' ? send(i, false) : recv(i))
    await until(async () => (await received()) >= inbound, 30000, 'warm received')
    await sleep(15000)

    const idleS = KIND === 'ctl' ? 180 : 30
    window = 'idle'
    const idle0 = sample()
    await sleep(idleS * 1000)
    const idle1 = sample()
    map('idle')

    if (HOLD) {
        const exeOf = cmd[0]!, tag = `rest ${DIR} ${GAP} rep=${REP} ${arm}`
        const r: any = { msgs: 0, traffic: [], drops, silent: null }
        const tiers: any[] = []
        const count = SIL ? 12 : GAP >= 30000 ? 10 : 30
        let n = 0
        const a = meas(app.pid!)
        const timer = setInterval(() => { r.traffic.push(emap(app.pid!, exeOf)); if (tiered) tiers.push(textTiers(app.pid!, exeOf, arm === 'hold' ? process.env.ORD_FILE_S! : process.env.ORD_FILE!)) }, 5000)
        const before = inbound
        firstContact = 0
        while (n < count) { await (DIR === 'send' ? send(100 + n, false) : recv(100 + n)); n++; await sleep(GAP) }
        clearInterval(timer)
        const b = meas(app.pid!)
        Object.assign(r, { msgs: n, sched: b.sched - a.sched, minflt: b.minflt - a.minflt, majflt: b.majflt - a.majflt, peak: b.hwm })
        const s0 = meas(app.pid!)
        let at = 0
        for (const t of SIL ? [5, 60, 120, 300, 600] : [60]) {
            await sleep((t - at) * 1000); at = t
            const now: any = emap(app.pid!, exeOf), tt = tiered ? textTiers(app.pid!, exeOf, arm === 'hold' ? process.env.ORD_FILE_S! : process.env.ORD_FILE!) : null, s = meas(app.pid!)
            if (t === 60) { r.silent = now; r.peak = s.hwm }
            if (SIL) console.log(`SIL ${tag} t=${t}: ${Object.entries(now ?? {}).map(([k, v]) => `${k}=${v}`).join(' ')} cpu-ms=${(s.sched - s0.sched).toFixed(1)} minflt=${s.minflt - s0.minflt} peak-kB=${s.hwm}`)
            if (tt) console.log(`TIERS ${tag} silent${t}: ${tierRow([tt])}`)
        }
        const delivered = DIR === 'recv' ? (await received()) - before : n
        await req('POST', '/s/s1/shutdown').catch(() => {})
        for (let i = 0; i < 240 && exited === null; i++) await sleep(250)
        if (exited === null) app.kill('SIGTERM') // our own child
        await server.stop()
        report(tag, r)
        if (tiers.length) console.log(`TIERS ${tag} traffic: ${tierRow(tiers)} samples=${tiers.length}`)
        const valid = firstContact === 0 && delivered === n && exited === 0
        console.log(`EXIT ${arm}: ${exited} msgs=${n} delivered=${delivered} first-contact=${firstContact}`)
        return { arm, valid, n }
    }
    if (KIND === 'order') {
        const exeOf = cmd[0]!, bpfS = GAP >= 5000 ? 40 : 30
        const r: any = { msgs: 0, traffic: [], drops, silent: null }
        let n = 0, from = 0, fp: Promise<void> | null = null
        const winS2 = control ? 50 : GAP >= 5000 ? 150 : 100
        const a = meas(app.pid!)
        const timer = control ? null : setInterval(() => { r.traffic.push(emap(app.pid!, exeOf)) }, 5000)
        if (control) fp = faults(app.pid!, exeOf, OUT, bpfS, () => { counting = true; from = n }).then((c: any) => { counting = false; r.bpf = c; r.msgs = n - from })
        const before = inbound
        firstContact = 0
        const end = performance.now() + winS2 * 1000
        while (performance.now() < end) { await (DIR === 'send' ? send(100 + n, false) : recv(100 + n)); n++; await sleep(GAP) }
        if (timer) clearInterval(timer)
        const b = meas(app.pid!)
        if (!control) Object.assign(r, { msgs: n, sched: b.sched - a.sched, minflt: b.minflt - a.minflt, majflt: b.majflt - a.majflt, peak: b.hwm })
        if (fp) await fp
        if (!control) { await sleep(10000); r.silent = emap(app.pid!, exeOf); r.peak = meas(app.pid!).hwm }
        const delivered = DIR === 'recv' ? (await received()) - before : n
        await req('POST', '/s/s1/shutdown').catch(() => {})
        for (let i = 0; i < 240 && exited === null; i++) await sleep(250)
        if (exited === null) app.kill('SIGTERM') // our own child
        await server.stop()
        report(`rest ${DIR} ${GAP} rep=${REP} ${arm}`, r)
        const valid = firstContact === 0 && delivered === n && exited === 0
        console.log(`EXIT ${arm}${control ? ' control' : ''}: ${exited} msgs=${n} delivered=${delivered} first-contact=${firstContact}`)
        return { arm, valid, n }
    }
    const winS = KIND === 'ctl' ? 40 : GAP >= 5000 ? 150 : 120
    firstContact = 0
    const before = inbound
    window = 'pace'
    const a = sample()
    const rss: number[] = [a.rss]
    const timer = setInterval(() => { try { rss.push(sample().rss); map('traffic') } catch {} }, 5000)
    const end = performance.now() + winS * 1000
    let n = 0
    while (performance.now() < end) {
        await (DIR === 'send' ? send(100 + n, true) : recv(100 + n))
        n++
        await sleep(GAP)
    }
    clearInterval(timer)
    const b = sample()
    window = 'after'
    await sleep(2500)
    const quiet = sample().rss
    map('quiet2s')
    await sleep(57500)
    const after = sample()
    map('silent60s')
    window = ''
    const delivered = DIR === 'recv' ? (await received()) - before : n
    await req('POST', '/s/s1/shutdown').catch(() => {})
    for (let i = 0; i < 240 && exited === null; i++) await sleep(250)
    if (exited === null) app.kill('SIGTERM') // our own child
    await server.stop()

    const q = (x: number) => (lat.length ? [...lat].sort((u, v) => u - v)[Math.min(lat.length - 1, Math.floor(lat.length * x))]!.toFixed(1) : '-')
    const valid = firstContact === 0 && delivered === n && exited === 0
    console.log(`RUN ${arm}: exit=${exited} msgs=${n} delivered=${delivered} first-contact=${firstContact} sched=${(b.sched - a.sched).toFixed(0)}ms per-msg=${((b.sched - a.sched) / n).toFixed(2)}ms rss=${Math.round(rss.reduce((s, x) => s + x, 0) / rss.length)}kB hwm0=${idle0.hwm}kB quiet2s5=${quiet}kB silent=${after.rss}kB peak=${after.hwm}kB p50=${q(0.5)} p99=${q(0.99)} ${valid ? 'VALID' : 'INVALID'}`)
    console.log(`IDLE ${arm}: ${((idle1.sched - idle0.sched) / (idleS / 60)).toFixed(0)} ms/min over ${idleS} s, rss=${idle1.rss}kB`)
    for (const [w, v] of Object.entries(qd)) {
        const big = v.cluster.filter((x) => x >= 128), small = v.cluster.filter((x) => x < 128)
        console.log(`EVENT ${arm} ${w}: msgs=${w === 'pace' ? n : 0} events=${v.event.length} clusters=${v.cluster.length} over128=${big.length} min-over=${big.length ? Math.min(...big) : '-'} max-under=${small.length ? Math.max(...small) : '-'} event-nets=${w === 'pace' ? '-' : v.at.join(',') || '-'}`)
    }
    return { arm, valid, n }
}

/* ctl: the three minutes of keepalives alone and the event counts, in the two keeping arms; meas: every arm, order turned on even reps */
const four = ['shipped', 'hold', 'shipped2', 'plain']
const turned = four.map((_, i) => four[(i + REP - 1) % 4])
const holdArms = process.env.LAB_MODE === 'silence' ? [process.env.LAB_ARM!] : [...(REP > 4 ? [...turned].reverse() : turned), ...(REP === 1 ? ['node'] : [])]
const arms = process.env.LAB_REG ? Array.from({ length: Number(process.env.LAB_REG) }, () => ['plain', 'shipped2', 'hold', 'node', 'base']).flat().map((_, i, all) => all[(i + REP - 1) % all.length]!) : KIND === 'hold' ? holdArms : KIND === 'train' ? ['train'] : KIND === 'order' ? [...rotated(REP), 'plain!', 'ordered!'] : KIND === 'mem' ? ['all'] : KIND === 'ctl' ? ['gap', 'gapnc'] : KIND === 'final' ? ['all', 'lab', 'base', 'base2', 'node'] : ['all', 'gap', 'gap2', 'none', 'node']
const runs = []
for (const a of REP % 2 || KIND === 'order' || KIND === 'hold' ? arms : [...arms].reverse()) runs.push(await run(a))
writeFileSync(`${OUT}/runs.json`, JSON.stringify({ gap: GAP, dir: DIR, kind: KIND, rep: REP, runs }, null, 1))
process.exit(runs.every((r) => r.valid) ? 0 : 1)
