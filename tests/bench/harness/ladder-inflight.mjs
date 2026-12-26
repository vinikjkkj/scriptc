// ladder-inflight.mjs <benchdir> (lab): ZAPO_BENCH_INFLIGHT=N caps the sends in flight of the two SEND scenarios (unset: unchanged, all at once);
// with SMAPS_IDLE_S set the client stays connected and idle that long before it disconnects, after printing IDLE-BEGIN.
import { readFileSync, writeFileSync } from 'node:fs'
const f = process.argv[2] + '/messaging.bench.ts'
let t = readFileSync(f, 'utf8')
let n = 0
t = t.replace(/(promises\[i\] = [\s\S]*?\}\)\n)(\s*)(\}\n\s*await Promise\.all\(promises\))/g, (m, a, ind, c) => { n++; return a + ind + '    if (BENCH_INFLIGHT > 0 && (i + 1) % BENCH_INFLIGHT === 0) await Promise.all(promises.slice(i + 1 - BENCH_INFLIGHT, i + 1))\n' + ind + c })
if (n !== 2) throw new Error('ladder-inflight: expected 2 send loops, found ' + n)
let k = 0
t = t.replace(/^([ \t]*)(await (?:fixture\.)?client\.disconnect\(\))/gm, (m, ind, call) => { k++; return ind + "if (BENCH_IDLE_S > 0) { console.log('IDLE-BEGIN'); await new Promise<void>((done) => setTimeout(done, BENCH_IDLE_S * 1000)) }\n" + ind + call })
if (k === 0) throw new Error('ladder-inflight: no disconnect found')
t = t.replace(/^function readScenarioFilter/m, "const BENCH_INFLIGHT = Number(process.env.ZAPO_BENCH_INFLIGHT ?? '0')\nconst BENCH_IDLE_S = Number(process.env.SMAPS_IDLE_S ?? '0')\n\nfunction readScenarioFilter")
// lab: ZAPO_BENCH_SESSIONS=N pairs N sessions against the one server and store, idles SMAPS_IDLE_S and exits.
const anchor = /^.*console\.log\(`paired in \$\{formatMs\(performance\.now\(\) - setupStart\)\}`\)\n/m
if (!anchor.test(t)) throw new Error('ladder-inflight: no pairing line')
const sessions = `    if (BENCH_SESSIONS > 0) {
        const extras: WaClient[] = []
        for (let i = 2; i <= BENCH_SESSIONS; i += 1) {
            const extra = new WaClient(
                {
                    store: storeFixture.store,
                    sessionId: 'zapo-idle-' + i,
                    chatSocketUrls: [rpc.serverUrl],
                    connectTimeoutMs: 60_000,
                    testHooks: {
                        noiseRootCa: rpc.noiseRootCa
                    }
                },
                NOOP_LOGGER
            )
            extra.once('auth_qr', (event: Parameters<WaClientEventMap['auth_qr']>[0]) => {
                const parsed = parsePairingQrString(event.qr)
                rpc.sendPairingMaterial({
                    advSecretKey: parsed.advSecretKey,
                    identityPublicKey: parsed.identityPublicKey
                })
            })
            const extraPaired = new Promise<void>((resolve, reject) => {
                const timer = setTimeout(() => reject(new Error('auth_paired timeout')), 60_000)
                extra.once('auth_paired', () => {
                    clearTimeout(timer)
                    resolve()
                })
            })
            const authed = rpc.waitForNextAuthenticatedPipeline()
            await extra.connect()
            await authed
            const pairing = rpc.runPairing('55118' + (1000000 + i) + ':1@s.whatsapp.net')
            const again = rpc.waitForNextAuthenticatedPipeline()
            await extraPaired
            await pairing
            await again
            await rpc.triggerPreKeyUpload()
            extras.push(extra)
        }
        const liveBefore = await rpc.livePipelines()
        console.log('IDLE-BEGIN sessions=' + (extras.length + 1))
        await new Promise<void>((done) => setTimeout(done, BENCH_IDLE_S * 1000))
        const liveAfter = await rpc.livePipelines()
        console.log('LIVE sessions=' + BENCH_SESSIONS + ' before=' + liveBefore + ' after=' + liveAfter)
        process.exit(liveBefore >= BENCH_SESSIONS && liveAfter >= BENCH_SESSIONS ? 0 : 3)
    }
`
t = t.replace(anchor, (line) => line + sessions)
t = t.replace(/^function readScenarioFilter/m, "const BENCH_SESSIONS = Number(process.env.ZAPO_BENCH_SESSIONS ?? '0')\n\nfunction readScenarioFilter")
writeFileSync(f, t)
// lab: count the live connections at the server
const edit = (name, anchorText, text) => {
    const p = process.argv[2] + '/' + name
    const src = readFileSync(p, 'utf8')
    if (!src.includes(anchorText)) throw new Error('ladder-inflight: no anchor in ' + name)
    writeFileSync(p, src.replace(anchorText, text + anchorText))
}
edit('server-rpc.ts', '    public async waitForAuthenticatedPipeline(', "    public async livePipelines(): Promise<number> {\n        return (await this.call('livePipelines')) as number\n    }\n\n")
edit('server-process.ts', '    waitForAuthenticatedPipeline: handleWaitForAuthenticatedPipeline,', "    livePipelines: () => (server as unknown as { pipelines: Set<unknown> }).pipelines.size,\n")
console.log('ladder-inflight: ' + n + ' loops, ' + k + ' idle points')
