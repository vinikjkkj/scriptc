// An async arrow with an expression body and a void promise adopts the promise it returns: it settles after it, and rejects with it.
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
const log: string[] = []
async function work(t: string): Promise<void> { await sleep(5); log.push('work ' + t) }
async function bad(t: string): Promise<void> { await sleep(5); throw new Error(t) }
class R { async close(t: string): Promise<void> { await work(t) } }
async function step(n: string, f: () => Promise<void>): Promise<void> {
    try { await f(); log.push(n + ' done') } catch (e) { log.push(n + ' caught ' + (e as Error).message) }
    await sleep(20)
    console.log(log.join(' | '))
    log.length = 0
}
async function declOpt(r: R | null): Promise<void> { return r?.close('declOpt') }
async function main(): Promise<void> {
    const some: R | null = log.length === 0 ? new R() : null
    const none: R | null = log.length === 0 ? null : new R()
    await step('expr', async () => work('expr'))
    await step('paren', async () => (work('paren')))
    await step('bad', async () => bad('boom'))
    await step('as', async () => work('as') as Promise<void>)
    await step('nonnull', async () => some!.close('nonnull'))
    await step('optHit', async () => some?.close('optHit'))
    await step('optMiss', async () => none?.close('optMiss'))
    await step('declOpt', () => declOpt(some))
    await step('and', async () => { if (some) return some.close('and') })
    await step('cond', async () => (some ? some.close('cond') : undefined))
    await step('condBoth', async () => (some ? work('c1') : work('c2')))
    await step('nullish', async () => none?.close('n') ?? work('nullish'))
    await step('then', async () => sleep(1).then(async () => work('then')))
    await step('thenExpr', () => sleep(1).then(() => work('thenExpr')))
    await step('nested', async () => (async () => work('nested'))())
    const q: Array<() => Promise<void>> = [async () => work('arr')]
    await step('arr', q[0]!)
}
void main()
