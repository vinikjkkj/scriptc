// diffieHellman(cb) and the promisified diffieHellman, generateKeyPair, sign and verify settle after the tick and microtask queues, as Node's
// threadpool jobs do, and refuse a bad key where Node does: thrown from the call, handed to the callback, or a rejection.
import { diffieHellman, generateKeyPairSync, generateKeyPair, sign, verify, createPublicKey, type KeyObject } from 'node:crypto'
import { promisify } from 'node:util'
type Opts = { privateKey: KeyObject; publicKey: KeyObject }
type Cb = (err: Error | null, secret: Buffer) => void
const x = generateKeyPairSync('x25519')
const x2 = generateKeyPairSync('x25519')
const e = generateKeyPairSync('ed25519')
const msg = Buffer.from('m')
const lowK = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b656e032100', 'hex'), Buffer.alloc(32)]), format: 'der', type: 'spki' })
const dhCb = diffieHellman as unknown as (o: Opts, cb: Cb) => void
const dhP = promisify(dhCb)
const genP = promisify(generateKeyPair)
const signP = promisify(sign)
const verifyP = promisify(verify)
const msgOf = (err: unknown): string => {
    const e2 = err as NodeJS.ErrnoException
    return `${e2.name}|${e2.code ?? '-'}|${e2.message}`
}
function call(n: string, o: Opts): void {
    try {
        dhCb(o, (err, s) => console.log(n, 'cb', err === null ? `ok ${s.length}` : msgOf(err)))
        console.log(n, 'returned')
    } catch (err) {
        console.log(n, 'threw', msgOf(err))
    }
}
async function prom(n: string, p: () => Promise<unknown>): Promise<void> {
    let pending: Promise<unknown>
    try {
        pending = p()
    } catch (err) {
        console.log(n, 'threw', msgOf(err))
        return
    }
    try {
        await pending
        console.log(n, 'resolved')
    } catch (err) {
        console.log(n, 'rejected', msgOf(err))
    }
}
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
async function order(n: string, start: () => Promise<unknown>): Promise<void> {
    const seen: string[] = []
    const p = start().then(() => { seen.push(n) })
    process.nextTick(() => seen.push('tick'))
    void Promise.resolve().then(() => seen.push('micro'))
    await p
    console.log('order', n, seen.join())
}
async function main(): Promise<void> {
    call('priv-pub', { privateKey: x.privateKey, publicKey: x2.publicKey })
    call('priv-priv', { privateKey: x.privateKey, publicKey: x2.privateKey })
    call('pub-pub', { privateKey: x.publicKey, publicKey: x2.publicKey })
    call('x-ed', { privateKey: x.privateKey, publicKey: e.publicKey })
    call('ed-ed', { privateKey: e.privateKey, publicKey: e.publicKey })
    call('low', { privateKey: x.privateKey, publicKey: lowK })
    await sleep(100)
    await prom('p-ok', () => dhP({ privateKey: x.privateKey, publicKey: x2.publicKey }))
    await prom('p-pub-pub', () => dhP({ privateKey: x.publicKey, publicKey: x2.publicKey }))
    await prom('p-x-ed', () => dhP({ privateKey: x.privateKey, publicKey: e.publicKey }))
    await prom('p-low', () => dhP({ privateKey: x.privateKey, publicKey: lowK }))
    await prom('sign-pub', () => signP(null, msg, e.publicKey))
    await prom('sign-x', () => signP(null, msg, x.privateKey))
    await prom('verify-x', () => verifyP(null, msg, x.publicKey, Buffer.alloc(64)))
    console.log('verify-priv', await verifyP(null, msg, e.privateKey, Buffer.alloc(64)))
    console.log('verify-short', await verifyP(null, msg, e.publicKey, Buffer.alloc(3)))
    const sig = await signP(null, msg, e.privateKey)
    console.log('verify-priv-good', await verifyP(null, msg, e.privateKey, sig), await verifyP(null, msg, e.publicKey, sig))
    const pair = await genP('x25519')
    const pair2 = await genP('x25519')
    const a = await dhP({ privateKey: pair.privateKey, publicKey: pair2.publicKey })
    const b = await dhP({ privateKey: pair2.privateKey, publicKey: pair.publicKey })
    console.log('gen', a.equals(b), a.length)
    const ed = await genP('ed25519')
    console.log('gen-ed', await verifyP(null, msg, ed.publicKey, await signP(null, msg, ed.privateKey)))
    await order('dh', () => dhP({ privateKey: x.privateKey, publicKey: x2.publicKey }))
    await order('gen', () => genP('x25519'))
    await order('sign', () => signP(null, msg, e.privateKey))
    await order('verify', () => verifyP(null, msg, e.publicKey, sig))
    await order('cb', () => new Promise<void>((r) => dhCb({ privateKey: x.privateKey, publicKey: x2.publicKey }, () => r())))
    // Many jobs in flight at once, each with its own key and message bytes.
    const work: Promise<boolean>[] = []
    for (let i = 0; i < 64; i++) {
        work.push((async (): Promise<boolean> => {
            const mine = await genP('x25519')
            const [k1, k2] = await Promise.all([
                dhP({ privateKey: mine.privateKey, publicKey: x.publicKey }),
                dhP({ privateKey: x.privateKey, publicKey: mine.publicKey }),
            ])
            const body = Buffer.from(`body ${i}`)
            const signed = await signP(null, body, e.privateKey)
            const good = await verifyP(null, body, e.publicKey, signed)
            body[0] = 0
            return k1.equals(k2) && good && !(await verifyP(null, body, e.publicKey, signed))
        })())
    }
    console.log('many', (await Promise.all(work)).every((v) => v))
    // The input bytes are taken at the call: a later write does not reach the job.
    const early = Buffer.from('early')
    const pendingSig = signP(null, early, e.privateKey)
    early.fill(0)
    console.log('copied', await verifyP(null, Buffer.from('early'), e.publicKey, await pendingSig))
    const probe = (diffieHellman as unknown as (o: Opts, cb: Cb) => Buffer | undefined)({ privateKey: x.privateKey, publicKey: x2.publicKey }, () => console.log('probe cb'))
    console.log('probe', probe === undefined)
}
void main()
