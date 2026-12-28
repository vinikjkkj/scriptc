// lab/wsagent: ladder-life.mjs <benchDir>: with ZAPO_BENCH_LIFE=<cycles> the separate-process bench lives that many equal cycles of events
// (send, receive, receipts, incoming retry, outbound replay, media up and down, reconnect) and stays quiet after each. Also patches the fake
// server (Node side) so that peers made on an earlier connection push on the current one.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
const dir = process.argv[2]
function edit(file, pairs) {
  const f = join(dir, file)
  let t = readFileSync(f, 'utf8').replace(/\r\n/g, '\n')
  for (const [from, to] of pairs) {
    if (t.split(from).length !== 2) { console.error(`ladder-life: ${file}: ${JSON.stringify(from)} not exactly once`); process.exit(4) }
    t = t.replace(from, () => to)
  }
  writeFileSync(f, t)
}

edit('server-rpc.ts', [[
  '    public async peerSendImageMessage(',
  "    public async lifeCount(): Promise<{ messages: number; receipts: number }> {\n        return (await this.call('lifeCount', {})) as { messages: number; receipts: number }\n    }\n\n    public async peerSendImageMessage("
]])
edit('server-process.ts', [[
  '    pipelineSendReceiptBatch: handlePipelineSendReceiptBatch as (',
  '    lifeCount: async () => {\n        const all = server!.capturedStanzaSnapshot()\n        return { messages: all.filter((n) => n.tag === \'message\').length, receipts: all.filter((n) => n.tag === \'receipt\').length }\n    },\n    pipelineSendReceiptBatch: handlePipelineSendReceiptBatch as ('
], [
  '    pipeline = await server.waitForNextAuthenticatedPipeline()\n',
  '    const previous = pipeline\n    pipeline = await server.waitForNextAuthenticatedPipeline()\n    if (previous && previous !== pipeline) {\n        lifeOld.push(previous)\n        for (const old of lifeOld) (old as any).sendStanza = (stanza: any) => pipeline!.sendStanza(stanza)\n    }\n'
], [
  'async function handleWaitForNextAuthenticatedPipeline(',
  'const lifeOld: WaFakeConnectionPipeline[] = []\n\nasync function handleWaitForNextAuthenticatedPipeline('
]])

const life = `
const lifeLeak: { n: number }[] = []

function lifeWait(what: string, cycle: number, p: Promise<unknown>): Promise<void> {
    return new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(what + ' stalled')), 45_000)
        p.then(
            () => {
                clearTimeout(timer)
                resolve()
            },
            (err: unknown) => {
                clearTimeout(timer)
                reject(err instanceof Error ? err : new Error(String(err)))
            }
        )
    })
}

async function lifeRun(
    rpc: ServerRpc,
    client: WaClient,
    contacts: readonly AbstractContactFixture[],
    groups: readonly AbstractGroupFixture[]
): Promise<ScenarioResult[]> {
    const cycles = Number(process.env.ZAPO_BENCH_LIFE)
    const events = (process.env.ZAPO_BENCH_LIFE_EVENTS ?? 'send,recv,receipts,retry,replay,media,reconnect').split(',')
    const leak = process.env.ZAPO_BENCH_LIFE_LEAK === '1'
    const has = (name: string): boolean => events.indexOf(name) >= 0
    const peerIds: string[] = []
    const jids: string[] = []
    for (let i = 0; i < 8; i += 1) {
        await rpc.ensurePreKeyPool(1)
        const jid = '551193000000' + i + '@s.whatsapp.net'
        const made = await rpc.createFakePeer({ jid, enableReplayCache: true })
        peerIds.push(made.peerId)
        jids.push(jid)
    }
    const payload = new Uint8Array(65536)
    for (let i = 0; i < payload.length; i += 1) payload[i] = (i * 31 + (i >> 8)) & 255
    const blob = await rpc.publishMediaBlob({ mediaType: 'image', plaintext: payload })
    const directPath = await rpc.mediaUrl(blob.path)
    const errors: string[] = []
    let nSend = 0
    let nRecv = 0
    let nReceipts = 0
    let nRetry = 0
    let nReplay = 0
    let nMediaUp = 0
    let nMediaDown = 0
    let nReconnect = 0
    let inbound = 0
    client.on('message', () => {
        inbound += 1
    })

    // ZAPO_BENCH_LIFE_X_<kind>=<n>: that kind of event n times a cycle, everything else as before
    const times = (name: string): number => Number(process.env['ZAPO_BENCH_LIFE_X_' + name] ?? '1')
    let unique = 0
    const quiet = async (cycle: number): Promise<void> => {
        for (let q = 1; q < times('quiet'); q += 1) {
            await rpc.lifeCount()
            await new Promise<void>((resolve) => setTimeout(resolve, 7_000))
        }
        const out = await rpc.lifeCount()
        console.log('@@LIFE ' + cycle + ' quiet errors=' + errors.length + ' in=' + inbound + ' out=' + out.messages + ' outReceipts=' + out.receipts + ' send=' + nSend + ' recv=' + nRecv + ' receipts=' + nReceipts + ' retry=' + nRetry + ' replay=' + nReplay + ' mediaUp=' + nMediaUp + ' mediaDown=' + nMediaDown + ' reconnect=' + nReconnect)
        await new Promise<void>((resolve) => setTimeout(resolve, cycle < Number(process.env['LIFE_QUIET_FROM'] ?? '0') ? 7000 : Number(process.env['LIFE_QUIET_MS'] ?? '7000')))
    }
    // control of the parked-frame count: this many awaits a cycle on a promise whose resolver is dropped
    const lifePark = async (i: number): Promise<void> => {
        await new Promise<void>((resolve) => {
            if (i < 0) resolve()
        })
        errors.push('lifePark resumed')
    }
    const step = async (name: string, cycle: number, run: () => Promise<void>): Promise<void> => {
        if (!has(name)) return
        try {
            for (let k = 0; k < times(name); k += 1) await run()
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err)
            errors.push(message)
            console.log('@@LIFEERR cycle=' + cycle + ' event=' + name + ' ' + message)
        }
    }

    await quiet(0)
    for (let c = 1; c <= cycles; c += 1) {
        await step('send', c, async () => {
            await scenarioSend1to1(client, contacts, 100)
            await scenarioSendGroup(client, groups, 20)
            nSend += 120
        })
        await step('recv', c, async () => {
            await scenarioRecv1to1(client, contacts, 100)
            await scenarioRecvGroup(client, groups, 20)
            nRecv += 120
        })
        await step('receipts', c, async () => {
            let got = 0
            let done: () => void = () => {}
            const all = new Promise<void>((resolve) => {
                done = resolve
            })
            const onReceipt = (): void => {
                got += 1
                if (got >= 100) done()
            }
            client.on('receipt', onReceipt)
            const inputs: { id: string; from: string }[] = []
            for (let i = 0; i < 100; i += 1) inputs.push({ id: 'life-r-' + c + '-' + i, from: contacts[i % contacts.length].userJid })
            await rpc.pipelineSendReceiptBatch(inputs)
            await lifeWait('receipts', c, all)
            nReceipts += got
            client.off('receipt', onReceipt)
        })
        await step('retry', c, async () => {
            const wait = rpc.waitForRetryReceipts(5, 30_000)
            const sends: Promise<void>[] = []
            for (let i = 0; i < 5; i += 1) {
                sends.push(rpc.peerSendConversation(peerIds[i], 'tampered ' + c, { id: 'life-in-' + c + '-' + i + '-' + (unique += 1), tamperMode: 'last-byte-xor-ff' }))
            }
            await Promise.all(sends)
            await lifeWait('retry', c, wait)
            nRetry += 5
        })
        await step('replay', c, async () => {
            for (let i = 5; i < 7; i += 1) {
                const first = rpc.peerExpectMessage(peerIds[i], 30_000)
                const sent = await client.message.send(jids[i], { conversation: 'replay ' + c })
                await lifeWait('replay-first', c, first)
                const again = rpc.peerExpectMessage(peerIds[i], 30_000)
                await rpc.peerSendRetryReceipt(peerIds[i], sent.id, { includeKeys: true })
                await lifeWait('replay-again', c, again)
                nReplay += 1
            }
        })
        await step('media', c, async () => {
            for (let i = 0; i < 3; i += 1) {
                await client.message.send(contacts[i].userJid, {
                    type: 'image',
                    media: payload,
                    mimetype: 'image/jpeg',
                    caption: 'life ' + c
                })
                nMediaUp += 1
            }
            for (let i = 0; i < 3; i += 1) {
                let listener: WaClientEventMap['message'] | null = null
                const arrived = new Promise<number>((resolve, reject) => {
                    listener = (event) => {
                        if (!event.message?.imageMessage) return
                        client.message.downloadBytes(event).then(
                            (data) => resolve(data.byteLength),
                            (err: unknown) => reject(err)
                        )
                    }
                    client.on('message', listener)
                })
                await rpc.peerSendImageMessage(peerIds[7], {
                    directPath,
                    mediaKey: blob.mediaKey,
                    fileSha256: blob.fileSha256,
                    fileEncSha256: blob.fileEncSha256,
                    fileLength: blob.fileLength,
                    mimetype: 'image/jpeg'
                })
                await lifeWait('media-down', c, arrived)
                if ((await arrived) !== payload.length) throw new Error('media download short')
                nMediaDown += 1
                if (listener) client.off('message', listener)
            }
        })
        await step('reconnect', c, async () => {
            for (let r = 0; r < Number(process.env.ZAPO_BENCH_LIFE_RECONNECTS ?? '1'); r += 1) {
            const next = rpc.waitForNextAuthenticatedPipeline()
            await client.disconnect()
            await client.connect()
            await lifeWait('reconnect', c, next)
            nReconnect += 1
            }
        })
        if (leak) for (let i = 0; i < 260; i += 1) lifeLeak.push({ n: c * 1000 + i })
        for (let i = 0; i < Number(process.env['ZAPO_BENCH_LIFE_PARK'] ?? '0'); i += 1) void lifePark(i)
        await quiet(c)
    }
    console.log('@@LIFE end errors=' + errors.length + ' leaked=' + lifeLeak.length)
    return []
}

async function runAllScenarios(`

edit('messaging.bench.ts', [
  ['await runAllScenarios(config, profiler, client, contacts, groups)', 'await lifeRun(rpc, client, contacts, groups)'],
  ['\nasync function runAllScenarios(', life],
])
if (readFileSync(join(dir, '_store-factory.ts'), 'utf8').includes('signalPreKeys: 16_384')) edit('_store-factory.ts', [[
  '        memory: { limits: { signalPreKeys: 16_384 } }\n',
  "        memory:\n            process.env.ZAPO_BENCH_LIFE_CAP === '1'\n                ? {\n                      limits: { signalPreKeys: 16_384, messageSecrets: 500, retryOutboundMessages: 500, retryInboundCounters: 500, deviceListUsers: 150, groupMetadataGroups: 64, chatMetadataChats: 64, privacyTokens: 100 },\n                      cacheTtlMs: { retryMs: 20_000, messageSecretMs: 30_000, groupMetadataMs: 30_000, chatMetadataMs: 30_000, deviceListMs: 60_000 }\n                  }\n                : { limits: { signalPreKeys: 16_384 } }\n"
]])
const f = join(dir, 'messaging.bench.ts')
writeFileSync(f, "import type { ServerRpc } from './server-rpc.js'\n" + readFileSync(f, 'utf8'))
// COUNTERPART (the fake server, run by Node): its media certificate has no subject alternative name, which only a client that does not verify accepts
const made = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '30', '-subj', '/CN=localhost', '-addext', 'subjectAltName=IP:127.0.0.1,DNS:localhost', '-keyout', join(dir, 'media-key.pem'), '-out', join(dir, 'media-ca.pem')], { stdio: 'ignore' })
if (made.status !== 0) process.exit(5)
const src = join(dir, '../src/infra/WaFakeMediaHttpsServer.ts')
let t = readFileSync(src, 'utf8')
for (const [name, file, kind] of [['FAKE_MEDIA_TLS_CERT_PEM', 'media-ca.pem', 'CERTIFICATE'], ['FAKE_MEDIA_TLS_KEY_PEM', 'media-key.pem', '(?:RSA )?PRIVATE KEY']]) {
  const re = new RegExp(`const ${name} = \\x60-----BEGIN ${kind}-----[^\\x60]*\\x60`)
  if (!re.test(t)) { console.error(`ladder-life: ${name} not found`); process.exit(5) }
  t = t.replace(re, () => `const ${name} = \x60${readFileSync(join(dir, file), 'utf8')}\x60`)
}
writeFileSync(src, t)
console.log('ladder-life: applied')
