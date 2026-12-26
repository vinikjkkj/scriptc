// Concise async arrows typed by their context: unions, optional calls, comma, generics, void operator and tick order.
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
const log: string[] = []
async function work(t: string): Promise<void> { await sleep(5); log.push('work ' + t) }
async function uwork(): Promise<unknown> { await sleep(5); log.push('work unknown'); return 1 }
type H = () => void | Promise<void>
function handler(t: string): void | Promise<void> { return work(t) }
function syncHandler(): void | Promise<void> { log.push('sync') }
class Thenable { then(res: (v: void) => void): void { log.push('then called'); setTimeout(() => { log.push('thenable settled'); res() }, 5) } }
class Host { async run(cb: () => Promise<void>): Promise<void> { await cb(); log.push('host after') } }
async function step(n: string, f: () => Promise<unknown> | void): Promise<void> {
    try { await f(); log.push(n + ' done') } catch (e) { log.push(n + ' caught ' + (e as Error).message) }
    await sleep(20)
    console.log(log.join(' | '))
    log.length = 0
}
function make<T>(f: () => Promise<T>): () => Promise<T> { return async () => f() }
async function order(n: string, f: () => Promise<void>): Promise<void> {
    const seen: string[] = []
    const p = f().then(() => { seen.push(n) })
    const tick = Promise.resolve().then(() => { seen.push('1') }).then(() => { seen.push('2') }).then(() => { seen.push('3') }).then(() => { seen.push('4') }).then(() => { seen.push('5') })
    await p
    await tick
    console.log(seen.join(''))
}
async function main(): Promise<void> {
    const done = Promise.resolve()
    await step('union', async () => handler('union'))
    await step('unionSync', async () => syncHandler())
    const h: H = () => handler('H')
    await step('viaH', async () => h())
    await step('unknown', async (): Promise<unknown> => uwork())
    await step('unknownVoid', async (): Promise<void> => { await uwork() })
    await step('comma', async () => (log.push('first'), work('comma')))
    const maybe: (() => Promise<void>) | undefined = log.length === 0 ? () => work('optcall') : undefined
    await step('optcall', async () => maybe?.())
    await step('generic', make<void>(() => work('generic')))
    await step('genericArrow', make(async () => work('genericArrow')))
    await step('host', () => new Host().run(async () => work('host')))
    await step('ann', async (): Promise<void> => work('ann'))
    const ctx: () => Promise<void> = async () => work('ctx')
    await step('ctx', ctx)
    await step('voidCtx', () => { const v: () => void = async () => work('voidCtx'); v() })
    await step('voidOp', async () => void work('voidOp'))
    await step('resolved', async () => done)
    await step('rejected', async () => Promise.reject(new Error('rej')))
    await order('expr', async () => done)
    await order('block', async () => { return done })
    await order('await', async () => await done)
    await order('stmt', async () => { await done })
    await order('void', async () => void done)
}
void main()
