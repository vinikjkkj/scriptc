/* lab/cpucore: rest-pace.mts <exe> <out-dir> : CPU and memory of one paced message through the REST app (never edited), against the zapo fake server (Node).
 * One arm = one app process: pair a session, open established chats with 5 contacts (both sides past the pre-key stage), warm, then
 *   idle window (only the client's own keepalives), paced window (send = POST sendText and the contact decrypts it; recv = the contact sends),
 *   silent window. Arms are env switches of the same binary, plus Node. Env: ZAPO_FAKE_SERVER, REST_APPDIR, LAB_GAP, LAB_DIR, LAB_KIND (meas | ctl), REP. */
import { spawn, spawnSync } from 'node:child_process'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { smapsAt } from './smapsat.mjs'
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
const ENVS: Record<string, Record<string, string>> = { all: {}, gap: { SCR_LAB_QUIET_DROP: '1' }, gap2: { SCR_LAB_QUIET_DROP: '1', SCR_LAB_KEEP_MS: '2000' }, none: OFF, node: {}, gapnc: { SCR_LAB_QUIET_DROP: '1', ZAPO_MYSQL_CLEANUP: '0' }, base: {}, base2: {}, lab: {}, plaint0: { SCR_HEAP_TRIM_MS: '0' } }

async function run(arm: string) {
    const GROUP = KIND === 'group' || KIND === 'perf' || KIND === 'trace'
    const control = (KIND === 'order' || GROUP) && arm.endsWith('!')
    if (control) arm = arm.slice(0, -1)
    // trace arms: '?' is timed per thread without strace, the other is traced on the wire
    const stat = KIND === 'trace' && arm.endsWith('?')
    const sys = KIND === 'trace' && arm.endsWith('#')
    if (stat || sys) arm = arm.slice(0, -1)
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
    const env: NodeJS.ProcessEnv = { ...process.env, ...ENVS[arm], ...(control ? { SCR_TEXT_DROP_STAT: '1' } : {}), ...(KIND === 'ctl' ? { SCR_LAB_QD_TRACE: '1' } : {}),
        ZAPO_REST_HOST: '127.0.0.1', ZAPO_REST_PORT: String(PORT), ZAPO_SESSION: 'drive', ZAPO_AUTOCONNECT: '0', ZAPO_REST_ALLOW_SHUTDOWN: '1',
        ZAPO_MYSQL_PORT: String(dbcfg.port), ZAPO_MYSQL_DATABASE: db,
        ZAPO_WS_URL: server.url, ZAPO_WS_CA_PUB: bytesToHex(server.noiseRootCa.publicKey), ZAPO_WS_CA_SERIAL: String(server.noiseRootCa.serial) }
    const cmd = arm === 'node' ? [process.execPath, ...(KIND === 'perf' || KIND === 'ledger' ? ['--perf-basic-prof', '--interpreted-frames-native-stack'] : []), join(APPDIR, 'zapo-rest-mysql.ts')] : KIND === 'train' ? [process.env.SCR_PGO_BIN!] : arm === 'm' ? [process.env.M_BIN!] : arm === 'ordered' ? [process.env.ORD_BIN!] : arm.startsWith('plain') ? [exe] : [arm.startsWith('base') ? process.env.BASE_BIN! : arm === 'lab' ? process.env.LAB_BIN! : exe]
    const app = spawn(cmd[0]!, cmd.slice(1), { cwd: APPDIR, env, stdio: ['ignore', 'pipe', 'pipe'] })
    const st = KIND === 'trace' && !stat && !sys ? spawn('strace', ['-f', '--seccomp-bpf', '-ttt', '-T', '-yy', '-xx', '-s', '4194304', '-e', 'trace=write,writev,sendto,sendmsg,read,readv,recvfrom,recvmsg,poll,ppoll,epoll_wait,epoll_pwait,epoll_pwait2', '-o', `${OUT}/strace-${arm}.txt`, '-p', String(app.pid)], { stdio: ['ignore', 'inherit', 'inherit'] }) : null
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
    for (let i = 0; i < 5; i++) peers.push(await server.createFakePeer({ jid: `${KIND === 'train' ? '55119' : '55118'}${String((KIND === 'train' ? 20000000 : 10000000) + i)}@s.whatsapp.net` }, pipeline))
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
        const MEMBERS = Number(process.env.LAB_MEMBERS || 256)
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

    if (KIND === 'trace') {
        const epoch = () => (performance.timeOrigin + performance.now()) / 1000
        const cpu = () => {
            const o: Record<string, number> = {}
            for (const t of readdirSync(`/proc/${app.pid}/task`)) { try { o[t] = Number(readFileSync(`/proc/${app.pid}/task/${t}/schedstat`, 'utf8').split(' ')[0]) / 1e6 } catch {} }
            return o
        }
        const marks: { s: number; e: number; got: number; warm: boolean }[] = []
        const rows: { ms: number; main: number; other: number }[] = []
        const groupJid = '120363900000000000@g.us'
        // '#': every system call of the 40 messages, stamped on CLOCK_MONOTONIC like the marks below
        const rec = sys ? spawn('perf', ['record', '-q', '-k', 'CLOCK_MONOTONIC', '-m', '1024', '-e', 'syscalls:sys_enter_*', '-o', `${OUT}/sys-${arm}.data`, '-p', String(app.pid)], { stdio: ['ignore', 'inherit', 'inherit'] }) : null
        if (rec) await sleep(3000)
        const mono = () => Number(process.hrtime.bigint()) / 1e9
        const win: { s: number; e: number }[] = []
        const whole0 = cpu()
        for (let i = 0; i < 40; i++) {
            const got = expectGroup()
            const c0 = cpu(), s = epoch(), ms = mono()
            await req('POST', '/s/s1/message/sendText', { to: groupJid, text: `pace ${100 + i}` })
            const e = epoch(), c1 = cpu()
            win.push({ s: ms, e: mono() })
            await got
            marks.push({ s, e, got: epoch(), warm: false })
            let other = 0
            for (const t in c1) if (t !== String(app.pid)) other += c1[t]! - (c0[t] ?? 0)
            rows.push({ ms: (e - s) * 1000, main: c1[String(app.pid)]! - c0[String(app.pid)]!, other })
            await sleep(GAP)
        }
        const whole1 = cpu()
        let wholeOther = 0
        for (const t in whole1) if (t !== String(app.pid)) wholeOther += whole1[t]! - (whole0[t] ?? 0)
        console.log(`WHOLE ${arm}${stat ? ' untraced' : sys ? ' under-perf' : ' under-strace'}: per message (answer and the gap after it) main-cpu-ms=${((whole1[String(app.pid)]! - whole0[String(app.pid)]!) / 40).toFixed(2)} other-threads-cpu-ms=${(wholeOther / 40).toFixed(2)}`)
        if (rec) { const done = new Promise((res) => rec.on('exit', res)); rec.kill('SIGINT'); await done; writeFileSync(`${OUT}/win-${arm}.json`, JSON.stringify({ pid: app.pid, win })) } // our own child
        if (st) { const done = new Promise((res) => st.on('exit', res)); st.kill('SIGINT'); await done; writeFileSync(`${OUT}/marks-${arm}.json`, JSON.stringify(marks)) } // our own child
        const med = (k: 'ms' | 'main' | 'other') => [...rows].map((r) => r[k]).sort((a, b) => a - b)[rows.length >> 1]!.toFixed(2)
        const mean = (k: 'ms' | 'main' | 'other') => (rows.reduce((a, r) => a + r[k], 0) / rows.length).toFixed(2)
        console.log(`THREADS ${arm}${stat ? ' untraced' : sys ? ' under-perf' : ' under-strace'}: n=${rows.length} request-ms p50=${med('ms')} main-cpu-ms p50=${med('main')} mean=${mean('main')} other-threads-cpu-ms p50=${med('other')} mean=${mean('other')} threads=${Object.keys(cpu()).length}`)
        await req('POST', '/s/s1/shutdown').catch(() => {})
        for (let i = 0; i < 240 && exited === null; i++) await sleep(250)
        if (exited === null) app.kill('SIGTERM') // our own child
        await server.stop()
        return { arm, valid: true, n: rows.length }
    }

    if (KIND === 'order' || KIND === 'ledger' || GROUP) {
        const exeOf = cmd[0]!, bpfS = GAP >= 5000 ? 40 : 30
        const r: any = { msgs: 0, traffic: [], drops, silent: null }
        let n = 0, from = 0, fp: Promise<void> | null = null
        const winS2 = control ? 50 : GAP >= 5000 ? 150 : 100
        const tool = KIND === 'perf' || KIND === 'ledger' ? spawn('perf', ['record', '-e', 'task-clock', '-c', '100000', '--call-graph', arm === 'node' ? 'fp' : 'dwarf', '-o', `${OUT}/perf-${arm}.data`, '-p', String(app.pid)], { stdio: 'inherit' }) : null
        if (tool) await sleep(1000)
        const a = meas(app.pid!)
        const timer = control ? null : setInterval(() => { r.traffic.push(emap(app.pid!, exeOf)) }, 5000)
        if (control) fp = faults(app.pid!, exeOf, OUT, bpfS, () => { counting = true; from = n }).then((c: any) => { counting = false; r.bpf = c; r.msgs = n - from })
        const before = inbound
        firstContact = 0
        const encBefore = JSON.stringify(enc)
        const end = performance.now() + winS2 * 1000
        while (performance.now() < end) { await (DIR === 'send' ? send(100 + n, GROUP) : recv(100 + n)); n++; await sleep(GAP) }
        if (timer) clearInterval(timer)
        const b = meas(app.pid!)
        if (tool) {
            tool.kill('SIGINT') // our own child
            if (tool.exitCode === null && tool.signalCode === null) await new Promise((r) => tool.on('exit', r))
            spawnSync('bash', ['-c', `perf script -i ${OUT}/perf-${arm}.data 2>/dev/null | gzip > ${OUT}/perf-${arm}-${DIR}-${GAP}-rep-${REP}.script.gz; rm ${OUT}/perf-${arm}.data`], { stdio: 'inherit' })
        }
        if (!control) Object.assign(r, { msgs: n, sched: b.sched - a.sched, minflt: b.minflt - a.minflt, majflt: b.majflt - a.majflt, peak: b.hwm })
        if (fp) await fp
        if (!control) { await sleep(GROUP ? 60000 : 10000); r.silent = emap(app.pid!, exeOf); r.peak = meas(app.pid!).hwm }
        const delivered = DIR === 'recv' ? (await received()) - before : n
        await req('POST', '/s/s1/shutdown').catch(() => {})
        for (let i = 0; i < 240 && exited === null; i++) await sleep(250)
        if (exited === null) app.kill('SIGTERM') // our own child
        await server.stop()
        report(`rest ${DIR} ${GAP} rep=${REP} ${arm}`, r)
        if (GROUP) {
            const s = [...lat].sort((x, y) => x - y)
            console.log(`LAT rest ${DIR} ${GAP} rep=${REP} ${arm}: p50=${s[Math.floor(s.length / 2)] ?? '-'} p99=${s[Math.floor(s.length * 0.99)] ?? '-'} n=${s.length}`)
            console.log(`ENC rest ${DIR} ${GAP} rep=${REP} ${arm}: before=${encBefore} after=${JSON.stringify(enc)}`)
        }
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
const arms = KIND === 'ledger' ? [0, 1, 2].map((i) => ['plain', 'm', 'node'][(i + REP - 1) % 3]!) : KIND === 'trace' ? ['plain?', 'node?', 'plain#', 'node#'] : KIND === 'train' ? ['train'] : KIND === 'perf' ? ['plain', 'node'] : KIND === 'group' && process.env.LAB_TRIM ? [...[['plain', 'plaint0', 'plain2'], ['plaint0', 'plain2', 'plain'], ['plain2', 'plain', 'plaint0']][(REP - 1) % 3]!, 'plain!', 'plaint0!'] : KIND === 'group' ? [...[['plain', 'node', 'plain2'], ['node', 'plain2', 'plain'], ['plain2', 'plain', 'node']][(REP - 1) % 3]!, 'plain!'] : KIND === 'order' ? [...rotated(REP), 'plain!', 'ordered!'] : KIND === 'mem' ? ['all'] : KIND === 'ctl' ? ['gap', 'gapnc'] : KIND === 'final' ? ['all', 'lab', 'base', 'base2', 'node'] : ['all', 'gap', 'gap2', 'none', 'node']
const runs = []
for (const a of REP % 2 || KIND === 'ledger' || KIND === 'order' || KIND === 'group' || KIND === 'perf' ? arms : [...arms].reverse()) runs.push(await run(a))
writeFileSync(`${OUT}/runs.json`, JSON.stringify({ gap: GAP, dir: DIR, kind: KIND, rep: REP, runs }, null, 1))
process.exit(runs.every((r) => r.valid) ? 0 : 1)
