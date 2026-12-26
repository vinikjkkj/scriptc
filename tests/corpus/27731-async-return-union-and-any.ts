// A returned value that may hold a promise (void | Promise<void>, p | undefined, any) is adopted by an async function of a void promise.
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
const log: string[] = []
async function work(t: string): Promise<void> { await sleep(5); log.push('work ' + t) }
async function bad(t: string): Promise<void> { await sleep(5); throw new Error(t) }
function orVoid(t: string): void | Promise<void> { return work(t) }
function orUndef(t: string): Promise<void> | undefined { return work(t) }
function orNull(t: string): Promise<void> | null { return work(t) }
function badOr(t: string): void | Promise<void> { return bad(t) }
async function sUnion(): Promise<void> { return orVoid('sUnion') }
async function sUndef(): Promise<void> { return orUndef('sUndef') }
async function sNull(): Promise<void> { return orNull('sNull') as unknown as void }
async function sAwait(): Promise<void> { await orVoid('sAwait') }
async function sCond(c: boolean): Promise<void> { return c ? work('sCond') : undefined }
async function sDyn(x: any): Promise<void> { return x }
async function sUnknownLocal(): Promise<void> { const x: any = work('sDynLocal'); return x }
async function step(n: string, f: () => Promise<void>): Promise<void> {
    try { await f(); log.push(n + ' done') } catch (e) { log.push(n + ' caught ' + (e as Error).message) }
    await sleep(20)
    console.log(log.join(' | '))
    log.length = 0
}
async function main(): Promise<void> {
    await step('sUnion', () => sUnion())
    await step('sUndef', () => sUndef())
    await step('sNull', () => sNull())
    await step('sAwait', () => sAwait())
    await step('sCond', () => sCond(log.length === 0))
    await step('sDyn', () => sDyn(work('sDyn')))
    await step('sDynLocal', () => sUnknownLocal())
    await step('aUndef', async () => orUndef('aUndef'))
}
void main()
